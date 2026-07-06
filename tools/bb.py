#!/usr/bin/env python3
"""Blockbench MCP JSON-RPC helper.

모듈:  from bb import call, eval_js
CLI:   python3 tools/bb.py <tool> '<json-args>'
"""
import json
import random
import re
import sys
import urllib.error
import urllib.request

URL = "http://localhost:4000/bb-mcp"
_session_id = None


def _post(payload, sid=None, timeout=120):
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
    }
    if sid:
        headers["mcp-session-id"] = sid
    req = urllib.request.Request(URL, data=json.dumps(payload).encode(), headers=headers)
    return urllib.request.urlopen(req, timeout=timeout)


def _init_session():
    resp = _post({
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05", "capabilities": {},
            "clientInfo": {"name": "monster-factory-tools", "version": "0.1"},
        },
    })
    sid = resp.headers.get("mcp-session-id")
    resp.read()
    _post({"jsonrpc": "2.0", "method": "notifications/initialized"}, sid).read()
    return sid


def _parse(body):
    if body.startswith("event:") or body.startswith("data:") or "\ndata:" in body:
        datas = re.findall(r"^data: (.*)$", body, re.M)
        body = datas[-1] if datas else body
    return json.loads(body)


def call(tool, args=None):
    """Blockbench MCP 도구 호출. 세션 만료(404) 시 자동 재초기화 후 1회 재시도."""
    global _session_id
    if _session_id is None:
        _session_id = _init_session()
    payload = {
        "jsonrpc": "2.0", "id": random.randint(1, 99999), "method": "tools/call",
        "params": {"name": tool, "arguments": args or {}},
    }
    try:
        body = _post(payload, _session_id).read().decode()
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
        _session_id = _init_session()
        body = _post(payload, _session_id).read().decode()
    msg = _parse(body)
    if "error" in msg:
        raise RuntimeError(msg["error"])
    return msg["result"]


def eval_js(code):
    return call("risky_eval", {"code": code})["content"][0]["text"]


if __name__ == "__main__":
    tool = sys.argv[1]
    args = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
    result = call(tool, args)

    def clean(o):
        if isinstance(o, dict):
            return {k: (f"<{len(v)} chars base64>" if k == "data" and isinstance(v, str) and len(v) > 200 else clean(v))
                    for k, v in o.items()}
        if isinstance(o, list):
            return [clean(x) for x in o]
        return o

    print(json.dumps(clean(result), ensure_ascii=False)[:2000])
