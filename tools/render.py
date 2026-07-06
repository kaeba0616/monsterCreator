#!/usr/bin/env python3
"""Blockbench에 열려 있는 모델의 애니메이션을 투명 WebM/GIF로 렌더.

사용:
  python3 tools/render.py --out jobs/j_xxx --spec '[
    {"name":"idle","len":2.0,"cam":{"position":[-24,16,-32],"target":[0,5,-1]}}
  ]'
산출: <out>/<name>.webm, <out>/<name>.gif, <out>/thumb.png (첫 애니 첫 프레임)
"""
import argparse
import base64
import io
import json
import os
import sys

import numpy as np
from PIL import Image
import imageio.v2 as imageio

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bb import call, eval_js  # noqa: E402

FPS = 20


def screenshot_rgba():
    result = call("capture_screenshot", {})
    for c in result["content"]:
        if c["type"] == "image":
            return Image.open(io.BytesIO(base64.b64decode(c["data"]))).convert("RGBA")
    raise RuntimeError("screenshot에 이미지가 없음")


def render_anim(name, length, cam, out_dir):
    call("set_camera_angle", {**cam, "projection": "perspective"})
    eval_js(f'Animation.all.find(a => a.name === "{name}").select(); "ok"')
    n = int(length * FPS)
    frames = []
    for i in range(n):
        call("animation_timeline", {"action": "set_time", "time": round(i / FPS, 4)})
        frames.append(screenshot_rgba())

    # 전체 프레임 알파 합집합 bbox로 크롭 (+16px 여백, 짝수 크기 보정)
    bbox = None
    for f in frames:
        b = f.split()[3].getbbox()
        if b:
            bbox = b if bbox is None else (
                min(bbox[0], b[0]), min(bbox[1], b[1]),
                max(bbox[2], b[2]), max(bbox[3], b[3]))
    if bbox is None:
        raise RuntimeError(f"{name}: 모든 프레임이 비어 있음 (카메라 확인)")
    m = 16
    W, H = frames[0].size
    bbox = (max(0, bbox[0] - m), max(0, bbox[1] - m), min(W, bbox[2] + m), min(H, bbox[3] + m))
    w = (bbox[2] - bbox[0]) // 2 * 2
    h = (bbox[3] - bbox[1]) // 2 * 2
    frames = [f.crop((bbox[0], bbox[1], bbox[0] + w, bbox[1] + h)) for f in frames]
    frames = [f.resize((f.width * 2, f.height * 2), Image.NEAREST) for f in frames]

    # 투명 WebM (vp9 + yuva420p)
    imageio.mimwrite(
        os.path.join(out_dir, f"{name}.webm"),
        [np.asarray(f) for f in frames], fps=FPS,
        codec="libvpx-vp9", pixelformat="yuva420p", quality=8,
        macro_block_size=1, output_params=["-auto-alt-ref", "0"])

    # 투명 GIF (팔레트 인덱스 255 = 투명)
    gif_frames = []
    for f in frames:
        alpha = f.split()[3]
        p = f.convert("RGB").convert("P", palette=Image.ADAPTIVE, colors=255)
        mask = alpha.point(lambda a: 255 if a <= 128 else 0)
        p.paste(255, mask)
        gif_frames.append(p)
    gif_frames[0].save(
        os.path.join(out_dir, f"{name}.gif"), save_all=True,
        append_images=gif_frames[1:], duration=int(1000 / FPS), loop=0,
        transparency=255, disposal=2)

    return frames[0]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--spec", required=True, help='[{"name","len","cam":{"position","target"}}]')
    args = ap.parse_args()
    spec = json.loads(args.spec)
    os.makedirs(args.out, exist_ok=True)

    first_frame = None
    for item in spec:
        print(f"--- {item['name']} ({item['len']}s)")
        frame0 = render_anim(item["name"], item["len"], item["cam"], args.out)
        if first_frame is None:
            first_frame = frame0
    first_frame.save(os.path.join(args.out, "thumb.png"))
    print("done:", ", ".join(i["name"] for i in spec))


if __name__ == "__main__":
    main()
