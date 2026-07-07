#!/usr/bin/env bun
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startServer } from './api'
import {
  appendChat, jobsDir, markChatDelivered, scanPending, updateJob, watchJobs,
} from './jobs'

const mcp = new Server(
  { name: 'monster-factory', version: '0.1.0' },
  {
    capabilities: { experimental: { 'claude/channel': {} }, tools: {} },
    instructions: [
      'monster-factory 채널: 이미지→픽셀 몬스터 변환 작업이',
      '<channel source="monster-factory" job_id="..." kind="...">로 도착한다.',
      '- kind="new_job": .claude/skills/monster-factory 스킬 절차대로 생성 파이프라인을 수행하라.',
      '- kind="chat": 해당 작업의 수정 요청. 작업 완료 후 reply 도구로 답하라 (job_id를 그대로 전달).',
      '- 진행 상태는 jobs/<job_id>/job.json의 status/progress 필드를 단계마다 직접 갱신한다.',
    ].join('\n'),
  },
)

mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: 'reply',
    description: '몬스터 작업 카드의 채팅에 답장을 보낸다',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', description: '채널 이벤트의 job_id' },
        text: { type: 'string', description: '사용자에게 보여줄 답변' },
      },
      required: ['job_id', 'text'],
    },
  }],
}))

mcp.setRequestHandler(CallToolRequestSchema, async (req) => {
  if (req.params.name !== 'reply') throw new Error(`unknown tool: ${req.params.name}`)
  const { job_id, text } = req.params.arguments as { job_id: string; text: string }
  const result = await appendChat(job_id, 'claude', text)
  if (!result) return { content: [{ type: 'text', text: `작업 ${job_id} 없음` }], isError: true }
  return { content: [{ type: 'text', text: 'sent' }] }
})

async function dispatchPending(): Promise<void> {
  for (const ev of await scanPending()) {
    const dir = join(jobsDir(), ev.job.id)
    if (ev.kind === 'new_job') {
      await mcp.notification({
        method: 'notifications/claude/channel',
        params: {
          content: [
            `새 몬스터 생성 작업: ${ev.job.id} (이름: ${ev.job.name})`,
            `입력 이미지: ${join(dir, ev.job.input)}`,
            `job.json: ${join(dir, 'job.json')}`,
            'monster-factory 스킬 절차에 따라 처리하세요.',
          ].join('\n'),
          meta: { job_id: ev.job.id, kind: 'new_job' },
        },
      })
      await updateJob(ev.job.id, { dispatchedAt: new Date().toISOString() })
    } else if (ev.message) {
      await mcp.notification({
        method: 'notifications/claude/channel',
        params: {
          content: [
            `작업 ${ev.job.id} (${ev.job.name}) 수정 요청: ${ev.message.text}`,
            `작업 폴더: ${dir}`,
            ev.job.outputs.bbmodel ? `기존 모델: ${join(dir, ev.job.outputs.bbmodel)}` : '',
            '완료 후 reply 도구로 답하세요.',
          ].filter(Boolean).join('\n'),
          meta: { job_id: ev.job.id, kind: 'chat' },
        },
      })
      await markChatDelivered(ev.job.id, ev.message.id)
    }
  }
}

let timer: ReturnType<typeof setTimeout> | null = null
let running = false
function schedule(): void {
  if (timer) clearTimeout(timer)
  timer = setTimeout(async () => {
    if (running) return schedule()
    running = true
    try {
      await dispatchPending()
    } catch (err) {
      console.error('[monster-factory] dispatch failed:', err)
    } finally {
      running = false
    }
  }, 300)
}

async function heartbeat(): Promise<void> {
  await writeFile(join(jobsDir(), '.channel-heartbeat'), new Date().toISOString()).catch(() => {})
}

await mcp.connect(new StdioServerTransport())
await mkdir(jobsDir(), { recursive: true }).catch(() => {})
await heartbeat()
setInterval(heartbeat, 20_000)
schedule()
watchJobs(schedule)
// watch 이벤트를 놓쳐도 미전달 이벤트가 갇히지 않도록 주기 재스캔 백스톱
setInterval(schedule, 5_000)

// 웹 UI용 API 서버를 함께 기동 (stdout은 MCP 프로토콜 전용 — 로그는 stderr로)
try {
  const server = startServer()
  console.error(`[monster-factory] API 서버 시작: http://127.0.0.1:${server.port}`)
} catch (err) {
  console.error('[monster-factory] API 서버 시작 실패 (이미 실행 중이면 무시해도 됨):', err)
}
