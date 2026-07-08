#!/usr/bin/env bun
// monster-factory 데몬: 웹 API(5174) + jobs 감시 + 작업마다 헤드리스 claude 워커 spawn.
// MCP 브리지(channel.ts)를 대체한다 — 대화 세션 의존/재시작 없이 항상 최신 코드로 처리.
import { spawn } from 'node:child_process'
import { openSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startServer } from './api'
import { jobsDir, markChatDelivered, scanPending, updateJob, watchJobs } from './jobs'

const REPO_DIR = join(import.meta.dir, '..')

// ── 직렬 작업 큐 (Blockbench 단일 인스턴스라 동시성 1) ──
const queue: Array<() => Promise<void>> = []
const enqueued = new Set<string>() // 중복 enqueue 방지 키
let busy = false

function runNext(): void {
  if (busy) return
  const task = queue.shift()
  if (!task) return
  busy = true
  task().finally(() => { busy = false; runNext() })
}

function enqueue(key: string, task: () => Promise<void>): void {
  if (enqueued.has(key)) return
  enqueued.add(key)
  queue.push(async () => {
    try { await task() } finally { enqueued.delete(key) }
  })
  runNext()
}

// ── 헤드리스 워커 ──
function spawnWorker(id: string, prompt: string, label: string): Promise<number> {
  return new Promise((resolve) => {
    const log = openSync(join(jobsDir(), id, 'worker.log'), 'a')
    console.log(`[daemon] 워커 시작: ${label}`)
    const child = spawn('claude', [
      '-p', prompt,
      '--dangerously-skip-permissions',
      '--output-format', 'text',
    ], { cwd: REPO_DIR, stdio: ['ignore', log, log] })
    child.on('exit', (code) => {
      console.log(`[daemon] 워커 종료(${label}): code ${code}`)
      resolve(code ?? -1)
    })
    child.on('error', (err) => {
      console.error(`[daemon] 워커 실행 실패(${label}):`, err)
      resolve(-1)
    })
  })
}

function newJobPrompt(id: string): string {
  const dir = join(jobsDir(), id)
  return [
    `monster-factory 신규 몬스터 생성 작업 ${id}를 처리해.`,
    `작업 폴더: ${dir}`,
    `입력 이미지(${join(dir, 'input.jpg')} 또는 input.*)와 job.json을 읽고,`,
    `.claude/skills/monster-factory/SKILL.md 절차대로 픽셀 3D 몬스터를 생성해.`,
    `각 단계마다 ${join(dir, 'job.json')}의 status/progress를 갱신하고, 완료되면 status를 "done"으로 설정해.`,
    `실패하면 status를 "failed"로, error 필드에 원인을 기록해.`,
  ].join('\n')
}

function chatPrompt(id: string, text: string): string {
  const dir = join(jobsDir(), id)
  return [
    `monster-factory 작업 ${id}의 수정 요청을 처리해: "${text}"`,
    `작업 폴더: ${dir}`,
    `.claude/skills/monster-factory/SKILL.md의 kind="chat" 절차를 따라라.`,
    `기존 모델(${join(dir, 'model.bbmodel')})을 로드해 요청대로 수정하고, 변경 산출물을 재익스포트/재렌더해.`,
    `완료 후 ${join(dir, 'job.json')}의 chat 배열에 role "claude", delivered true 메시지로`,
    `무엇을 어떻게 만들었는지 1~3문장 답변을 추가해.`,
  ].join('\n')
}

// ── 디스패치 (직렬화) ──
let dispatching = false
async function dispatch(): Promise<void> {
  if (dispatching) return
  dispatching = true
  try {
    for (const ev of await scanPending()) {
      if (ev.kind === 'new_job') {
        await updateJob(ev.job.id, { dispatchedAt: new Date().toISOString() })
        enqueue(`new:${ev.job.id}`, () => spawnWorker(ev.job.id, newJobPrompt(ev.job.id), `new_job ${ev.job.id}`).then(() => {}))
      } else if (ev.message) {
        await markChatDelivered(ev.job.id, ev.message.id)
        const text = ev.message.text
        enqueue(`chat:${ev.message.id}`, () => spawnWorker(ev.job.id, chatPrompt(ev.job.id, text), `chat ${ev.job.id}`).then(() => {}))
      }
    }
  } catch (err) {
    console.error('[daemon] dispatch 실패:', err)
  } finally {
    dispatching = false
  }
}

// UI 상태등(session)이 참조하는 하트비트를 데몬이 갱신 (기존 채널 브리지 대체)
async function heartbeat(): Promise<void> {
  await writeFile(join(jobsDir(), '.channel-heartbeat'), new Date().toISOString()).catch(() => {})
}

const server = startServer()
console.log(`[daemon] monster-factory API: http://127.0.0.1:${server.port}`)
void heartbeat()
setInterval(() => { void heartbeat() }, 20_000)
watchJobs(() => { void dispatch() })
setInterval(() => { void dispatch() }, 5_000)
void dispatch()
