# Monster Factory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 이미지를 업로드하면 실행 중인 Claude Code 세션이 Blockbench MCP로 픽셀 몬스터를 만들어 glTF/영상/bbmodel을 돌려주는 개인용 웹 도구.

**Architecture:** React 웹앱(Vite, :5173) ↔ Bun API 서버(:5174) ↔ `jobs/` 파일 저장소 ↔ Bun 채널 엔트리(Claude Code가 stdio MCP 서브프로세스로 스폰) ↔ Claude Code 세션 ↔ Blockbench MCP(:4000). 작업 상태의 원천은 `jobs/<ID>/job.json` 파일이며, 브리지는 파일을 감시해 SSE로 브라우저에 밀어준다. 채널 엔트리는 세션과 수명을 같이하므로 API 서버와 **별도 프로세스**로 분리한다(같은 `bridge/` 모듈 공유) — 이래야 세션이 꺼져 있어도 업로드가 동작하고 작업이 queued로 보존된다.

**Tech Stack:** Bun + TypeScript(bridge), `@modelcontextprotocol/sdk`(채널), Vite + React + TypeScript + Tailwind CSS v4(web), three.js(GLTFLoader/OrbitControls), Python(PIL·numpy·imageio, Blockbench 조종·렌더).

## Global Constraints

- 런타임: Bun ≥ 1.1 (bridge 실행·테스트·web 패키지 관리 모두 bun 사용)
- 포트: Vite 5173, API 5174, Blockbench MCP 4000 — 전부 `127.0.0.1` 바인딩 (localhost 전용이 곧 접근 통제)
- 채널은 연구 미리보기: Claude Code ≥ v2.1.80, 실행 플래그 `claude --dangerously-load-development-channels server:monster-factory`
- job.json 쓰기는 항상 원자적(temp 파일 + rename). 스키마의 유일한 정의는 `bridge/jobs.ts`이며 `web/src/types.ts`는 이를 그대로 미러링
- status 값(고정): `queued | analyzing | modeling | texturing | animating | rendering | done | failed`
- UI 문구는 한국어
- Python 의존성은 이전 세션에서 설치됨. 없으면: `pip install --break-system-packages --user pillow numpy imageio imageio-ffmpeg`
- 커밋 메시지 끝: `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`

## File Structure

```
bridge/
├── package.json          # deps: @modelcontextprotocol/sdk
├── jobs.ts               # 작업 저장소: 타입, CRUD, 채팅, 대기작업 스캔, 디렉터리 감시
├── api.ts                # API 서버 (:5174): REST + SSE + 산출물 서빙 + 상태 점검
├── channel.ts            # 채널 엔트리: stdio MCP, 이벤트 푸시, reply 도구, 하트비트
└── tests/
    ├── jobs.test.ts
    └── api.test.ts
web/
├── vite.config.ts        # react + tailwind 플러그인, /api 프록시
└── src/
    ├── types.ts          # Job 타입 (bridge/jobs.ts 미러)
    ├── api.ts            # fetch 클라이언트 + fileUrl
    ├── hooks.ts          # useJobs(SSE), useStatus(폴링)
    ├── App.tsx           # 보드 + 상세 오버레이 전환
    └── components/
        ├── Board.tsx     # 헤더(상태등)+업로드 드롭존+카드 그리드
        ├── JobCard.tsx
        ├── JobDetail.tsx # 3열: 뷰어/영상·다운로드/채팅
        ├── ModelViewer.tsx
        ├── VideoPanel.tsx
        └── ChatPanel.tsx
tools/
├── bb.py                 # Blockbench MCP 헬퍼 (세션 자동 초기화 + 404 복구, 모듈+CLI)
├── render.py             # 애니메이션 → 투명 WebM/GIF/썸네일 (JSON 스펙 인자)
└── examples/gentex_slime.py  # 텍스처 생성 참조 패턴 (슬라임 검증본)
.claude/skills/monster-factory/SKILL.md   # 세션 파이프라인 절차
.mcp.json                 # monster-factory 채널 서버 등록
```

---

### Task 1: Bridge 작업 저장소 (`bridge/jobs.ts`)

**Files:**
- Create: `bridge/package.json`
- Create: `bridge/jobs.ts`
- Test: `bridge/tests/jobs.test.ts`

**Interfaces:**
- Consumes: 없음 (최하층)
- Produces (이후 모든 태스크가 사용):
  - 타입 `Job`, `JobStatus`, `ChatMessage`, `VideoOutput`, `JobOutputs`, `PendingEvent`
  - `jobsDir(): string` — `MF_JOBS_DIR` 환경변수 우선, 기본 `<repo>/jobs`
  - `createJob(image: Uint8Array, ext: string, name: string): Promise<Job>`
  - `getJob(id: string): Promise<Job | null>`
  - `listJobs(): Promise<Job[]>` — createdAt 내림차순
  - `updateJob(id: string, patch: Partial<Job>): Promise<Job | null>`
  - `appendChat(id: string, role: 'user' | 'claude', text: string): Promise<{ job: Job; message: ChatMessage } | null>`
  - `markChatDelivered(id: string, messageId: string): Promise<void>`
  - `scanPending(): Promise<PendingEvent[]>`
  - `watchJobs(onChange: (jobId: string) => void): () => void` — recursive watch, 실패 시 1초 폴링 폴백

- [ ] **Step 1: bridge 패키지 초기화**

```bash
mkdir -p bridge/tests && cd bridge && bun init -y && bun add @modelcontextprotocol/sdk && cd ..
```

`bridge/package.json`을 다음으로 정리 (bun init 결과물 덮어쓰기):

```json
{
  "name": "monster-factory-bridge",
  "type": "module",
  "dependencies": {
    "@modelcontextprotocol/sdk": "^1.0.0"
  }
}
```

bun init이 만든 `index.ts`, `README.md` 등 불필요 파일은 삭제한다.

- [ ] **Step 2: 실패하는 테스트 작성** — `bridge/tests/jobs.test.ts`

```ts
import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as store from '../jobs'

beforeAll(async () => {
  process.env.MF_JOBS_DIR = await mkdtemp(join(tmpdir(), 'mf-jobs-'))
})

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47])

describe('job store', () => {
  test('createJob writes input file and queued job.json', async () => {
    const job = await store.createJob(PNG, 'png', '슬라임')
    expect(job.id).toStartWith('j_')
    expect(job.status).toBe('queued')
    expect(job.input).toBe('input.png')
    expect(job.dispatchedAt).toBeNull()
    const onDisk = await store.getJob(job.id)
    expect(onDisk?.name).toBe('슬라임')
    expect(await Bun.file(join(store.jobsDir(), job.id, 'input.png')).exists()).toBe(true)
  })

  test('listJobs returns newest first', async () => {
    const a = await store.createJob(PNG, 'png', 'a')
    await Bun.sleep(5)
    const b = await store.createJob(PNG, 'png', 'b')
    const list = await store.listJobs()
    const ids = list.map(j => j.id)
    expect(ids.indexOf(b.id)).toBeLessThan(ids.indexOf(a.id))
  })

  test('updateJob patches fields and bumps updatedAt', async () => {
    const job = await store.createJob(PNG, 'png', 'x')
    await Bun.sleep(5)
    const upd = await store.updateJob(job.id, { status: 'modeling', progress: '큐브 배치 중' })
    expect(upd?.status).toBe('modeling')
    expect(upd!.updatedAt > job.updatedAt).toBe(true)
    expect(await store.updateJob('j_none', {})).toBeNull()
  })

  test('appendChat: user message starts undelivered, claude message delivered', async () => {
    const job = await store.createJob(PNG, 'png', 'x')
    const u = await store.appendChat(job.id, 'user', '공격 모션 추가해줘')
    expect(u?.message.delivered).toBe(false)
    const c = await store.appendChat(job.id, 'claude', '만들었어요')
    expect(c?.message.delivered).toBe(true)
    expect(c?.job.chat.length).toBe(2)
  })

  test('scanPending: new_job until dispatched, chat until marked', async () => {
    const job = await store.createJob(PNG, 'png', 'x')
    let pending = await store.scanPending()
    expect(pending.some(p => p.kind === 'new_job' && p.job.id === job.id)).toBe(true)

    await store.updateJob(job.id, { dispatchedAt: new Date().toISOString() })
    pending = await store.scanPending()
    expect(pending.some(p => p.kind === 'new_job' && p.job.id === job.id)).toBe(false)

    const { message } = (await store.appendChat(job.id, 'user', '수정해줘'))!
    pending = await store.scanPending()
    const chat = pending.find(p => p.kind === 'chat' && p.job.id === job.id)
    expect(chat?.message?.text).toBe('수정해줘')

    await store.markChatDelivered(job.id, message.id)
    pending = await store.scanPending()
    expect(pending.some(p => p.kind === 'chat' && p.job.id === job.id)).toBe(false)
  })
})
```

- [ ] **Step 3: 테스트 실패 확인**

Run: `cd bridge && bun test tests/jobs.test.ts`
Expected: FAIL — `Cannot find module '../jobs'`

- [ ] **Step 4: 구현** — `bridge/jobs.ts`

```ts
import { watch } from 'node:fs'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'

export type JobStatus =
  | 'queued' | 'analyzing' | 'modeling' | 'texturing'
  | 'animating' | 'rendering' | 'done' | 'failed'

export interface ChatMessage {
  id: string
  role: 'user' | 'claude'
  text: string
  at: string
  delivered: boolean
}

export interface VideoOutput { anim: string; webm?: string; gif?: string }

export interface JobOutputs {
  thumbnail?: string
  gltf?: string
  bbmodel?: string
  videos: VideoOutput[]
}

export interface Job {
  id: string
  name: string
  status: JobStatus
  progress: string
  error: string | null
  createdAt: string
  updatedAt: string
  dispatchedAt: string | null
  input: string
  animations: string[]
  outputs: JobOutputs
  chat: ChatMessage[]
}

export interface PendingEvent {
  kind: 'new_job' | 'chat'
  job: Job
  message?: ChatMessage
}

export function jobsDir(): string {
  return resolve(process.env.MF_JOBS_DIR ?? join(import.meta.dir, '..', 'jobs'))
}

export function newJobId(now = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '_')
  const rand = Math.random().toString(36).slice(2, 6)
  return `j_${stamp}_${rand}`
}

async function writeJob(job: Job): Promise<void> {
  job.updatedAt = new Date().toISOString()
  const path = join(jobsDir(), job.id, 'job.json')
  const tmp = `${path}.tmp`
  await writeFile(tmp, JSON.stringify(job, null, 2))
  await rename(tmp, path)
}

export async function createJob(image: Uint8Array, ext: string, name: string): Promise<Job> {
  const id = newJobId()
  const dir = join(jobsDir(), id)
  await mkdir(dir, { recursive: true })
  const input = `input.${ext}`
  await writeFile(join(dir, input), image)
  const now = new Date().toISOString()
  const job: Job = {
    id, name, status: 'queued', progress: '대기 중', error: null,
    createdAt: now, updatedAt: now, dispatchedAt: null,
    input, animations: [], outputs: { videos: [] }, chat: [],
  }
  await writeJob(job)
  return job
}

export async function getJob(id: string): Promise<Job | null> {
  try {
    return JSON.parse(await readFile(join(jobsDir(), id, 'job.json'), 'utf8')) as Job
  } catch {
    return null
  }
}

export async function listJobs(): Promise<Job[]> {
  let entries: string[] = []
  try {
    entries = await readdir(jobsDir())
  } catch {
    return []
  }
  const jobs = await Promise.all(entries.filter(e => e.startsWith('j_')).map(getJob))
  return jobs
    .filter((j): j is Job => j !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export async function updateJob(id: string, patch: Partial<Job>): Promise<Job | null> {
  const job = await getJob(id)
  if (!job) return null
  Object.assign(job, patch)
  await writeJob(job)
  return job
}

export async function appendChat(
  id: string, role: 'user' | 'claude', text: string,
): Promise<{ job: Job; message: ChatMessage } | null> {
  const job = await getJob(id)
  if (!job) return null
  const message: ChatMessage = {
    id: crypto.randomUUID(), role, text,
    at: new Date().toISOString(),
    delivered: role === 'claude',
  }
  job.chat.push(message)
  await writeJob(job)
  return { job, message }
}

export async function markChatDelivered(id: string, messageId: string): Promise<void> {
  const job = await getJob(id)
  if (!job) return
  const msg = job.chat.find(m => m.id === messageId)
  if (!msg) return
  msg.delivered = true
  await writeJob(job)
}

export async function scanPending(): Promise<PendingEvent[]> {
  const out: PendingEvent[] = []
  for (const job of await listJobs()) {
    if (job.status === 'queued' && !job.dispatchedAt) out.push({ kind: 'new_job', job })
    for (const message of job.chat) {
      if (message.role === 'user' && !message.delivered) out.push({ kind: 'chat', job, message })
    }
  }
  return out
}

export function watchJobs(onChange: (jobId: string) => void): () => void {
  try {
    const watcher = watch(jobsDir(), { recursive: true }, (_event, filename) => {
      if (typeof filename === 'string' && filename.endsWith('job.json')) {
        onChange(filename.split(sep)[0])
      }
    })
    return () => watcher.close()
  } catch {
    // recursive watch 미지원 환경: updatedAt 폴링 폴백
    const seen = new Map<string, string>()
    const timer = setInterval(async () => {
      for (const job of await listJobs()) {
        if (seen.get(job.id) !== job.updatedAt) {
          seen.set(job.id, job.updatedAt)
          onChange(job.id)
        }
      }
    }, 1000)
    return () => clearInterval(timer)
  }
}
```

- [ ] **Step 5: 테스트 통과 확인**

Run: `cd bridge && bun test tests/jobs.test.ts`
Expected: PASS (5 tests)

- [ ] **Step 6: 커밋**

```bash
git add bridge/package.json bridge/jobs.ts bridge/tests/jobs.test.ts bridge/bun.lock
git commit -m "feat(bridge): 파일 기반 작업 저장소"
```

---

### Task 2: Bridge API 서버 (`bridge/api.ts`)

**Files:**
- Create: `bridge/api.ts`
- Test: `bridge/tests/api.test.ts`

**Interfaces:**
- Consumes: Task 1의 `jobs.ts` 전부
- Produces:
  - `startServer(port?: number)` — Bun.serve 인스턴스 반환 (테스트에서 port 0 사용)
  - HTTP API (web이 사용):
    - `POST /api/jobs` multipart(`image` 파일, 선택 `name`) → 201 Job
    - `GET /api/jobs` → Job[]
    - `GET /api/jobs/:id` → Job | 404
    - `POST /api/jobs/:id/chat` JSON `{text}` → Job (user 메시지 추가됨)
    - `POST /api/jobs/:id/retry` → Job (queued로 리셋)
    - `GET /api/jobs/:id/files/:name` → 파일 (경로조작 차단)
    - `GET /api/events` → SSE: 접속 시 `event: snapshot`(전체 목록), 변경 시 `event: job`(단건)
    - `GET /api/status` → `{ api: true, session: boolean, blockbench: boolean }`
  - 하트비트 규약: 채널 엔트리(Task 3)가 `jobs/.channel-heartbeat`를 20초마다 touch → mtime 60초 이내면 session=true

- [ ] **Step 1: 실패하는 테스트 작성** — `bridge/tests/api.test.ts`

```ts
import { describe, test, expect, beforeAll, afterAll } from 'bun:test'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let base = ''
let server: ReturnType<typeof import('../api').startServer>

beforeAll(async () => {
  process.env.MF_JOBS_DIR = await mkdtemp(join(tmpdir(), 'mf-api-'))
  const { startServer } = await import('../api')
  server = startServer(0)
  base = `http://127.0.0.1:${server.port}`
})

afterAll(() => server.stop(true))

const upload = async (name = '슬라임') => {
  const fd = new FormData()
  fd.append('image', new File([new Uint8Array([1, 2, 3])], 'slime.png', { type: 'image/png' }))
  fd.append('name', name)
  return fetch(`${base}/api/jobs`, { method: 'POST', body: fd })
}

describe('api', () => {
  test('POST /api/jobs creates queued job', async () => {
    const res = await upload()
    expect(res.status).toBe(201)
    const job = await res.json()
    expect(job.status).toBe('queued')
    expect(job.name).toBe('슬라임')
  })

  test('GET /api/jobs and /api/jobs/:id', async () => {
    const job = await (await upload('둘째')).json()
    const list = await (await fetch(`${base}/api/jobs`)).json()
    expect(list.some((j: { id: string }) => j.id === job.id)).toBe(true)
    const one = await (await fetch(`${base}/api/jobs/${job.id}`)).json()
    expect(one.name).toBe('둘째')
    expect((await fetch(`${base}/api/jobs/j_none`)).status).toBe(404)
  })

  test('POST chat appends undelivered user message', async () => {
    const job = await (await upload()).json()
    const res = await fetch(`${base}/api/jobs/${job.id}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '날개 크게' }),
    })
    const updated = await res.json()
    expect(updated.chat.at(-1).text).toBe('날개 크게')
    expect(updated.chat.at(-1).delivered).toBe(false)
  })

  test('POST retry resets to queued/undispatched', async () => {
    const job = await (await upload()).json()
    const store = await import('../jobs')
    await store.updateJob(job.id, { status: 'failed', error: '엉망', dispatchedAt: 'x' })
    const res = await fetch(`${base}/api/jobs/${job.id}/retry`, { method: 'POST' })
    const updated = await res.json()
    expect(updated.status).toBe('queued')
    expect(updated.dispatchedAt).toBeNull()
    expect(updated.error).toBeNull()
  })

  test('files endpoint serves outputs, blocks traversal', async () => {
    const job = await (await upload()).json()
    const store = await import('../jobs')
    await writeFile(join(store.jobsDir(), job.id, 'thumb.png'), new Uint8Array([9]))
    expect((await fetch(`${base}/api/jobs/${job.id}/files/thumb.png`)).status).toBe(200)
    expect((await fetch(`${base}/api/jobs/${job.id}/files/..%2F..%2Fjob.json`)).status).toBe(400)
    expect((await fetch(`${base}/api/jobs/${job.id}/files/none.png`)).status).toBe(404)
  })

  test('GET /api/status reports api up', async () => {
    const status = await (await fetch(`${base}/api/status`)).json()
    expect(status.api).toBe(true)
    expect(typeof status.session).toBe('boolean')
    expect(typeof status.blockbench).toBe('boolean')
  })
})
```

- [ ] **Step 2: 테스트 실패 확인**

Run: `cd bridge && bun test tests/api.test.ts`
Expected: FAIL — `Cannot find module '../api'`

- [ ] **Step 3: 구현** — `bridge/api.ts`

```ts
import { stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  appendChat, createJob, getJob, jobsDir, listJobs, updateJob, watchJobs, type Job,
} from './jobs'

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp',
}

const sseListeners = new Set<(chunk: string) => void>()

function broadcast(event: string, data: unknown): void {
  const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  for (const emit of sseListeners) emit(chunk)
}

async function checkBlockbench(): Promise<boolean> {
  try {
    await fetch('http://127.0.0.1:4000/bb-mcp', { signal: AbortSignal.timeout(1000) })
    return true
  } catch {
    return false
  }
}

async function checkSession(): Promise<boolean> {
  try {
    const s = await stat(join(jobsDir(), '.channel-heartbeat'))
    return Date.now() - s.mtimeMs < 60_000
  } catch {
    return false
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

async function handleUpload(req: Request): Promise<Response> {
  const form = await req.formData()
  const image = form.get('image')
  if (!(image instanceof File)) return json({ error: 'image 파일이 필요합니다' }, 400)
  const ext = EXT_BY_MIME[image.type]
  if (!ext) return json({ error: `지원하지 않는 형식: ${image.type}` }, 400)
  const name = (form.get('name') as string | null) || image.name.replace(/\.[^.]+$/, '') || '이름없음'
  const job = await createJob(new Uint8Array(await image.arrayBuffer()), ext, name)
  return json(job, 201)
}

async function route(req: Request): Promise<Response> {
  const url = new URL(req.url)
  const p = url.pathname

  if (p === '/api/jobs' && req.method === 'POST') return handleUpload(req)
  if (p === '/api/jobs' && req.method === 'GET') return json(await listJobs())

  if (p === '/api/status' && req.method === 'GET') {
    const [session, blockbench] = await Promise.all([checkSession(), checkBlockbench()])
    return json({ api: true, session, blockbench })
  }

  if (p === '/api/events' && req.method === 'GET') {
    const stream = new ReadableStream({
      async start(ctrl) {
        ctrl.enqueue(`event: snapshot\ndata: ${JSON.stringify(await listJobs())}\n\n`)
        const emit = (chunk: string) => {
          try { ctrl.enqueue(chunk) } catch { sseListeners.delete(emit) }
        }
        sseListeners.add(emit)
        req.signal.addEventListener('abort', () => sseListeners.delete(emit))
      },
    })
    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
    })
  }

  const m = p.match(/^\/api\/jobs\/([^/]+)(?:\/(chat|retry|files\/(.+)))?$/)
  if (!m) return json({ error: 'not found' }, 404)
  const [, id, action, fileRaw] = m

  if (!action && req.method === 'GET') {
    const job = await getJob(id)
    return job ? json(job) : json({ error: 'not found' }, 404)
  }

  if (action === 'chat' && req.method === 'POST') {
    const { text } = (await req.json()) as { text?: string }
    if (!text?.trim()) return json({ error: 'text가 필요합니다' }, 400)
    const result = await appendChat(id, 'user', text.trim())
    return result ? json(result.job) : json({ error: 'not found' }, 404)
  }

  if (action === 'retry' && req.method === 'POST') {
    const job = await updateJob(id, {
      status: 'queued', dispatchedAt: null, error: null, progress: '재시도 대기',
    })
    return job ? json(job) : json({ error: 'not found' }, 404)
  }

  if (action?.startsWith('files/') && req.method === 'GET') {
    const name = decodeURIComponent(fileRaw ?? '')
    if (!name || name !== basename(name) || name.startsWith('.')) {
      return json({ error: 'invalid filename' }, 400)
    }
    const file = Bun.file(join(jobsDir(), id, name))
    if (!(await file.exists())) return json({ error: 'not found' }, 404)
    return new Response(file)
  }

  return json({ error: 'not found' }, 404)
}

export function startServer(port = Number(process.env.MF_API_PORT ?? 5174)) {
  const server = Bun.serve({
    port, hostname: '127.0.0.1', idleTimeout: 0,
    fetch: route,
  })
  watchJobs(async (jobId) => {
    const job = await getJob(jobId)
    if (job) broadcast('job', job satisfies Job)
  })
  return server
}

if (import.meta.main) {
  const server = startServer()
  console.log(`monster-factory API: http://127.0.0.1:${server.port}`)
}
```

- [ ] **Step 4: 테스트 통과 확인**

Run: `cd bridge && bun test`
Expected: PASS (jobs 5 + api 6)

- [ ] **Step 5: 커밋**

```bash
git add bridge/api.ts bridge/tests/api.test.ts
git commit -m "feat(bridge): REST+SSE API 서버"
```

---

### Task 3: 채널 엔트리 (`bridge/channel.ts`) + `.mcp.json`

**Files:**
- Create: `bridge/channel.ts`
- Create: `.mcp.json`

**Interfaces:**
- Consumes: Task 1의 `scanPending`, `updateJob`, `markChatDelivered`, `appendChat`, `watchJobs`, `jobsDir`
- Produces:
  - Claude Code가 스폰하는 stdio MCP 채널 서버. 이벤트는 `<channel source="monster-factory" job_id="..." kind="new_job|chat">` 형태로 세션에 도착
  - MCP 도구 `reply(job_id: string, text: string)` — 세션이 카드 채팅에 답할 때 호출 (세션에서 도구 이름: `mcp__monster-factory__reply`)
  - `jobs/.channel-heartbeat` 파일을 20초마다 갱신 (Task 2의 session 상태 점검이 읽음)

- [ ] **Step 1: 구현** — `bridge/channel.ts`

채널 프로토콜은 단위 테스트가 어려우므로(스폰·stdio 필요) 순수 로직은 Task 1의 `scanPending`에 이미 테스트돼 있고, 이 파일은 얇은 배선만 담당한다. 검증은 Step 3의 수동 스모크 테스트로 한다.

```ts
#!/usr/bin/env bun
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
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
    try { await dispatchPending() } finally { running = false }
  }, 300)
}

async function heartbeat(): Promise<void> {
  await writeFile(join(jobsDir(), '.channel-heartbeat'), new Date().toISOString()).catch(() => {})
}

await mcp.connect(new StdioServerTransport())
await heartbeat()
setInterval(heartbeat, 20_000)
schedule()
watchJobs(schedule)
```

- [ ] **Step 2: `.mcp.json` 작성** (저장소 루트)

```json
{
  "mcpServers": {
    "monster-factory": { "command": "bun", "args": ["./bridge/channel.ts"] }
  }
}
```

- [ ] **Step 3: 수동 스모크 테스트**

터미널 1 — API 서버:

```bash
bun bridge/api.ts
```

터미널 2 — 채널 세션 (새 Claude Code):

```bash
claude --dangerously-load-development-channels server:monster-factory
```

시작 배너 아래 `Channels (experimental) messages from server:monster-factory ...` 문구 확인. MCP 서버 동의 대화상자가 뜨면 **Use this MCP server** 선택.

터미널 3 — 작업 생성:

```bash
curl -s -X POST http://127.0.0.1:5174/api/jobs \
  -F image=@refs/slime.jpg -F name=스모크테스트 | head -c 300
```

Expected:
- 터미널 2 세션에 `<channel source="monster-factory" job_id="j_..." kind="new_job">` 이벤트 도착
- `jobs/j_*/job.json`의 `dispatchedAt`이 채워짐
- `curl -s http://127.0.0.1:5174/api/status` → `{"api":true,"session":true,...}` (하트비트 확인)

동작 확인 후 테스트 작업 폴더는 삭제: `rm -rf jobs/j_*`

- [ ] **Step 4: 커밋**

```bash
git add bridge/channel.ts .mcp.json
git commit -m "feat(bridge): Claude Code 채널 엔트리 + reply 도구"
```

---

### Task 4: 렌더 도구 승격 (`tools/`)

**Files:**
- Create: `tools/bb.py`
- Create: `tools/render.py`
- Create: `tools/examples/gentex_slime.py`

**Interfaces:**
- Consumes: Blockbench MCP (http://localhost:4000/bb-mcp, streamable HTTP)
- Produces (SKILL.md와 세션이 사용):
  - `tools/bb.py` — 모듈: `call(tool: str, args: dict) -> dict` (세션 자동 초기화, 404 시 1회 재초기화 후 재시도), `eval_js(code: str) -> str`. CLI: `python3 tools/bb.py <tool> '<json-args>'`
  - `tools/render.py` — CLI: `python3 tools/render.py --out <DIR> --spec '<JSON>'` where spec = `[{"name":"idle","len":2.0,"cam":{"position":[x,y,z],"target":[x,y,z]}}]`. 산출: `<DIR>/<name>.webm`(투명 vp9), `<DIR>/<name>.gif`(투명 GIF), 첫 애니 첫 프레임으로 `<DIR>/thumb.png`

이 코드는 이전 세션에서 실제 렌더에 사용해 검증된 스크립트를 인자화한 것이다. 세션 관리만 새로 추가(기존엔 수동 세션 파일 사용).

- [ ] **Step 1: `tools/bb.py` 작성**

```python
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
```

- [ ] **Step 2: `tools/render.py` 작성**

```python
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
```

- [ ] **Step 3: `tools/examples/gentex_slime.py` 작성** — 텍스처 생성 참조 패턴(슬라임 검증본, SKILL.md에서 링크)

이전 세션의 검증본 그대로, 저장 경로만 인자화:

```python
#!/usr/bin/env python3
"""64x64 픽셀 텍스처 생성 패턴 (슬라임 검증본).

새 몬스터마다 이 구조를 복사해 팔레트·UV 좌표·부위를 바꿔 쓴다:
- 부위당 3톤 (기본/그림자/하이라이트), 윤곽선 없음
- noise()로 단조로움 제거, 평면 부속(날개)은 투명 배경에 실루엣만
사용: python3 gentex_slime.py <출력.png>
"""
import sys
from PIL import Image

BASE   = (142, 99, 184, 255)
SHADOW = (107, 71, 155, 255)
DEEP   = (74, 46, 115, 255)
HILITE = (201, 168, 232, 255)
EYE    = (43, 20, 69, 255)
FANG   = (255, 255, 255, 255)
BLUSH  = (201, 127, 184, 255)
WING   = (122, 79, 168, 255)
CLEAR  = (0, 0, 0, 0)

img = Image.new("RGBA", (64, 64), CLEAR)
px = img.load()

def rect(x1, y1, x2, y2, c):
    for y in range(y1, y2):
        for x in range(x1, x2):
            px[x, y] = c

def noise(x1, y1, x2, y2, c, mod=11):
    for y in range(y1, y2):
        for x in range(x1, x2):
            if (x * 7 + y * 13) % mod == 0:
                px[x, y] = c

# ---- body_bottom sides: N(0,0) S(12,0) E(24,0) W(36,0), 12x6 each ----
for ox in (0, 12, 24, 36):
    rect(ox, 0, ox + 12, 5, BASE)
    rect(ox, 5, ox + 12, 6, SHADOW)
    noise(ox, 1, ox + 12, 5, SHADOW, 17)
# 얼굴 (북면): 눈/입/송곳니/볼터치
for p in [(2, 0), (3, 0), (3, 1), (4, 1), (4, 2)]: px[p[0], p[1]] = EYE
for p in [(9, 0), (8, 0), (8, 1), (7, 1), (7, 2)]: px[p[0], p[1]] = EYE
rect(5, 3, 7, 5, EYE)
px[6, 3] = FANG
px[0, 2] = BLUSH; px[1, 2] = BLUSH; px[10, 2] = BLUSH; px[11, 2] = BLUSH

rect(0, 6, 12, 18, BASE)     # body_bottom up
rect(12, 6, 24, 18, DEEP)    # body_bottom down

# ---- ears ----
rect(24, 6, 27, 9, BASE); px[24, 6] = SHADOW; px[26, 6] = SHADOW
rect(30, 6, 32, 9, SHADOW)
rect(32, 6, 34, 9, SHADOW)
rect(34, 6, 37, 8, HILITE)

# ---- body_top sides ----
for ox in (0, 10, 20, 30):
    rect(ox, 18, ox + 10, 21, BASE)
    noise(ox, 18, ox + 10, 21, SHADOW, 19)
    noise(ox, 18, ox + 10, 19, HILITE, 7)

# ---- body_top up: 광택 덩어리 ----
rect(0, 21, 10, 31, BASE)
noise(0, 21, 10, 31, SHADOW, 23)
rect(2, 23, 7, 26, HILITE)
rect(3, 22, 6, 23, HILITE)
rect(3, 26, 6, 27, HILITE)
rect(10, 21, 20, 31, SHADOW)  # down

# ---- wings: 투명 배경에 실루엣 ----
def wing(ox, oy, flip):
    pat = ["..WWW", "WWWWW", "W.W.W", "W...W"]
    for y, row in enumerate(pat):
        for x, ch in enumerate(row):
            if ch == "W":
                xx = (4 - x) if flip else x
                px[ox + xx, oy + y] = WING
    tip = ox + (4 if flip else 0)
    px[tip, oy + 3] = DEEP
    px[tip, oy + 2] = DEEP

wing(40, 18, False)
wing(50, 18, True)

img.save(sys.argv[1] if len(sys.argv) > 1 else "slime_skin.png")
print("texture written")
```

- [ ] **Step 4: 검증** — Blockbench가 켜져 있고 슬라임 모델(`models/slime.bbmodel`)이 열려 있는 상태에서:

```bash
python3 tools/bb.py list_tools 2>/dev/null || python3 tools/bb.py capture_screenshot
mkdir -p /tmp/mf-render-test
python3 tools/render.py --out /tmp/mf-render-test --spec '[{"name":"idle","len":2.0,"cam":{"position":[-24,16,-32],"target":[0,5,-1]}}]'
ls -la /tmp/mf-render-test   # idle.webm, idle.gif, thumb.png 확인
```

Expected: 3개 파일 생성, `idle.webm` 재생 시 투명 배경으로 슬라임 idle 루프. (Blockbench가 꺼져 있으면 이 검증은 E2E(Task 10)로 미룬다 — 코드는 검증된 원본의 인자화라 위험이 낮음.)

- [ ] **Step 5: 커밋**

```bash
git add tools/
git commit -m "feat(tools): Blockbench MCP 헬퍼와 렌더 파이프라인 승격"
```

---

### Task 5: 세션 파이프라인 스킬 (`.claude/skills/monster-factory/SKILL.md`)

**Files:**
- Create: `.claude/skills/monster-factory/SKILL.md`

**Interfaces:**
- Consumes: `tools/bb.py`, `tools/render.py`, `tools/examples/gentex_slime.py`, `models/slime-blueprint.md`(형식 참조), Task 3의 채널 이벤트 형식과 `reply` 도구
- Produces: 채널 이벤트를 받은 세션이 따르는 표준 절차 문서 (코드 아님)

- [ ] **Step 1: SKILL.md 작성**

````markdown
---
name: monster-factory
description: monster-factory 채널 이벤트(<channel source="monster-factory">) 수신 시 — 이미지→픽셀 몬스터 생성 및 수정 작업 처리 절차
---

# Monster Factory 파이프라인

전제: Blockbench 데스크톱 + MCP 플러그인(:4000) 실행 중. 도구: `tools/bb.py`(call 헬퍼, 세션 자동관리), `tools/render.py`.

## job.json 갱신 규칙

각 단계 **진입 시** `jobs/<job_id>/job.json`의 `status`/`progress`를 갱신한다(Edit 도구 또는 python). 실패 시 `status: "failed"` + `error`에 원인을 기록하고 중단한다. `updatedAt`도 함께 갱신(ISO 8601).

## kind="new_job" 처리 절차

1. **분석** (`status: "analyzing"`): 입력 이미지를 Read로 열람 → 큐브 설계도를 `jobs/<id>/blueprint.md`로 작성. 형식은 `models/slime-blueprint.md` 참조. 규칙: 큐브 6~20개, 부위당 3톤 팔레트, 텍스처 64×64, 정면은 북(-z).
2. **모델링** (`status: "modeling"`): `create_project`(Generic/free) → `create_texture`(64×64, 임시) → `place_cube`(**texture 인자 필수**, 없으면 "No texture found" 에러) → 그룹 구성.
   **본 계층 규칙(중요)**: `root > body(몸통 큐브 전부) > 부속 그룹(날개·꼬리·팔 등)`. 부속은 반드시 body의 **자식**이어야 몸의 이동/스케일 키프레임이 전파된다. 재배치: `eval_js("Group.all.find(g=>g.name==='wing_left').addTo(Group.all.find(g=>g.name==='body'))")`.
   UV 해상도 확인: `Project.texture_width/height = 64`, per-texture UV면 `texture.uv_width = texture.uv_height = 64` 설정 후 `Canvas.updateAllUVs(); Canvas.updateAll()`.
3. **텍스처** (`status: "texturing"`): risky_eval로 큐브별 per-face UV 좌표 배치 → PIL 스크립트로 64×64 텍스처 생성(패턴: `tools/examples/gentex_slime.py` — 3톤, 윤곽선 없음, noise 디더링, 평면 부속은 투명 실루엣) → data URL로 `create_texture` 교체 적용.
4. **애니메이션** (`status: "animating"`): idle 1종 (2초 루프, 스쿼시&스트레치 + 부속 회전). 생성 후 이름 정리 필수: 자동으로 `animation.` 접두사가 붙으므로 `eval_js('Animation.all.forEach(a=>a.name=a.name.replace("animation.",""))')`. job.json `animations: ["idle"]` 갱신.
5. **익스포트**: `export_model` codec `"project"` → `jobs/<id>/model.bbmodel`. glTF: `export_model` codec `"gltf"` → `jobs/<id>/model.gltf` (codec 목록은 `list_export_formats`로 확인; gltf codec이 없으면 `eval_js("Codecs.gltf.export()")` 경로 사용). job.json `outputs.bbmodel`/`outputs.gltf` 갱신.
6. **렌더** (`status: "rendering"`): 카메라는 모델 크기에 맞게 — 기준: 슬라임(높이 12)에서 `position [-24,16,-32], target [0,5,-1]`. 큰 모델이면 비례해 물러난다.

   ```bash
   python3 tools/render.py --out jobs/<id> --spec '[{"name":"idle","len":2.0,"cam":{"position":[-24,16,-32],"target":[0,5,-1]}}]'
   ```

   렌더 후 프레임이 잘렸는지 thumb.png를 열어 확인(잘렸으면 카메라 후퇴 후 재실행). job.json `outputs.videos: [{"anim":"idle","webm":"idle.webm","gif":"idle.gif"}]`, `outputs.thumbnail: "thumb.png"` 갱신.
7. **완료**: `status: "done"`, `progress: "완료"`.

## kind="chat" 처리 절차 (수정 요청)

1. Blockbench에 해당 프로젝트가 열려 있지 않으면 로드: `eval_js('Codecs.project.load(JSON.parse(...), {path: "..."})')` 대신 간단하게 — `call("risky_eval", {"code": "Blockbench.read(['<abs path to model.bbmodel>'], {}, f => loadModelFile(f))"})`. 로드 확인: `eval_js("Project.name")`.
2. 요청 수행 (애니메이션 추가, 모델 수정 등). 새 애니메이션은 이름 규칙(접두사 제거) 동일 적용, job.json `animations`에 추가.
3. 변경이 모델에 미치면 bbmodel/glTF 재익스포트, 새·변경 애니메이션은 render.py로 렌더해 `outputs.videos`에 추가.
4. **reply 도구로 답변** (`mcp__monster-factory__reply`, job_id 전달): 무엇을 어떻게 만들었는지 1~3문장.

## 함정 모음 (이전 세션 검증)

- `risky_eval` 인자 키는 `code` (`expression` 아님)
- `place_cube`는 texture 파라미터 없으면 실패 — 항상 텍스처 먼저 생성
- 모델이 산산조각/투명으로 보이면 UV 해상도 불일치 — 위 2번의 UV 확인 절차 수행
- 애니메이션 선택: `Animation.all.find(a=>a.name==='idle').select()` (자동 선택에 의존하지 말 것)
- MCP HTTP 404 = 세션 만료 — `tools/bb.py`가 자동 재초기화하므로 그냥 재시도
- 렌더에서 점프 애니메이션이 뷰포트를 벗어나면 카메라 position을 뒤로·위로
````

- [ ] **Step 2: 검증** — 스킬 파일 문법 확인 (frontmatter 파싱)

```bash
head -5 .claude/skills/monster-factory/SKILL.md
```

Expected: `---`로 시작하고 `name: monster-factory` 표시.

- [ ] **Step 3: 커밋**

```bash
git add .claude/skills/monster-factory/SKILL.md
git commit -m "feat(skill): monster-factory 세션 파이프라인 절차"
```

---

### Task 6: 웹 스캐폴드 + API 클라이언트 (`web/`)

**Files:**
- Create: `web/` (Vite react-ts 템플릿)
- Modify: `web/vite.config.ts`
- Modify: `web/src/index.css`
- Create: `web/src/types.ts`
- Create: `web/src/api.ts`
- Create: `web/src/hooks.ts`

**Interfaces:**
- Consumes: Task 2의 HTTP API (프록시 `/api` → :5174)
- Produces (컴포넌트 태스크들이 사용):
  - `types.ts`: `Job`, `JobStatus`, `ChatMessage`, `VideoOutput`, `JobOutputs` — bridge/jobs.ts와 동일 형태
  - `api.ts`: `uploadImage(file: File): Promise<Job>`, `sendChat(id: string, text: string): Promise<Job>`, `retryJob(id: string): Promise<Job>`, `fileUrl(id: string, name: string): string`
  - `hooks.ts`: `useJobs(): Job[]` (SSE 실시간), `useStatus(): { api: boolean; session: boolean; blockbench: boolean }` (5초 폴링)

- [ ] **Step 1: 스캐폴드**

```bash
bun create vite web --template react-ts
cd web && bun install && bun add three && bun add -d @types/three && bun add tailwindcss @tailwindcss/vite && cd ..
```

- [ ] **Step 2: `web/vite.config.ts` 교체**

```ts
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: { '/api': 'http://127.0.0.1:5174' },
  },
})
```

- [ ] **Step 3: `web/src/index.css` 교체 + 템플릿 잔재 제거**

```css
@import "tailwindcss";
```

`web/src/App.css` 삭제, `web/src/assets/react.svg` 삭제. `App.tsx`는 Task 7에서 교체하므로 여기선 임시로 `export default function App() { return <div>monster factory</div> }` 로 축소하고 `import './App.css'` 제거.

- [ ] **Step 4: `web/src/types.ts` 작성** (bridge/jobs.ts 미러)

```ts
export type JobStatus =
  | 'queued' | 'analyzing' | 'modeling' | 'texturing'
  | 'animating' | 'rendering' | 'done' | 'failed'

export interface ChatMessage {
  id: string
  role: 'user' | 'claude'
  text: string
  at: string
  delivered: boolean
}

export interface VideoOutput { anim: string; webm?: string; gif?: string }

export interface JobOutputs {
  thumbnail?: string
  gltf?: string
  bbmodel?: string
  videos: VideoOutput[]
}

export interface Job {
  id: string
  name: string
  status: JobStatus
  progress: string
  error: string | null
  createdAt: string
  updatedAt: string
  dispatchedAt: string | null
  input: string
  animations: string[]
  outputs: JobOutputs
  chat: ChatMessage[]
}

export const STATUS_LABEL: Record<JobStatus, string> = {
  queued: '대기', analyzing: '분석', modeling: '모델링', texturing: '텍스처',
  animating: '애니메이션', rendering: '렌더링', done: '완료', failed: '실패',
}

export const STATUS_ORDER: JobStatus[] = [
  'queued', 'analyzing', 'modeling', 'texturing', 'animating', 'rendering', 'done',
]
```

- [ ] **Step 5: `web/src/api.ts` 작성**

```ts
import type { Job } from './types'

async function expectOk(res: Response): Promise<Job> {
  if (!res.ok) throw new Error(await res.text())
  return res.json()
}

export async function uploadImage(file: File): Promise<Job> {
  const fd = new FormData()
  fd.append('image', file)
  return expectOk(await fetch('/api/jobs', { method: 'POST', body: fd }))
}

export async function sendChat(id: string, text: string): Promise<Job> {
  return expectOk(await fetch(`/api/jobs/${id}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  }))
}

export async function retryJob(id: string): Promise<Job> {
  return expectOk(await fetch(`/api/jobs/${id}/retry`, { method: 'POST' }))
}

export const fileUrl = (id: string, name: string) =>
  `/api/jobs/${id}/files/${encodeURIComponent(name)}`
```

- [ ] **Step 6: `web/src/hooks.ts` 작성**

```ts
import { useEffect, useMemo, useState } from 'react'
import type { Job } from './types'

export function useJobs(): Job[] {
  const [byId, setById] = useState<Record<string, Job>>({})

  useEffect(() => {
    const es = new EventSource('/api/events')
    es.addEventListener('snapshot', (e) => {
      const list: Job[] = JSON.parse((e as MessageEvent).data)
      setById(Object.fromEntries(list.map(j => [j.id, j])))
    })
    es.addEventListener('job', (e) => {
      const job: Job = JSON.parse((e as MessageEvent).data)
      setById(prev => ({ ...prev, [job.id]: job }))
    })
    return () => es.close()
  }, [])

  return useMemo(
    () => Object.values(byId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [byId],
  )
}

export interface BackendStatus { api: boolean; session: boolean; blockbench: boolean }

export function useStatus(): BackendStatus {
  const [status, setStatus] = useState<BackendStatus>({ api: false, session: false, blockbench: false })
  useEffect(() => {
    let alive = true
    const tick = async () => {
      try {
        const s = await (await fetch('/api/status')).json()
        if (alive) setStatus(s)
      } catch {
        if (alive) setStatus({ api: false, session: false, blockbench: false })
      }
    }
    tick()
    const t = setInterval(tick, 5000)
    return () => { alive = false; clearInterval(t) }
  }, [])
  return status
}
```

- [ ] **Step 7: 타입체크 + 빌드 확인**

Run: `cd web && bun run build`
Expected: `tsc` + vite build 성공 (경고 없이 dist 생성)

- [ ] **Step 8: 커밋**

```bash
git add web
git commit -m "feat(web): Vite+React 스캐폴드, API 클라이언트, SSE 훅"
```

---

### Task 7: 작업보드 (`Board.tsx`, `JobCard.tsx`, `App.tsx`)

**Files:**
- Create: `web/src/components/Board.tsx`
- Create: `web/src/components/JobCard.tsx`
- Modify: `web/src/App.tsx`

**Interfaces:**
- Consumes: Task 6의 `useJobs`, `useStatus`, `uploadImage`, `retryJob`, `fileUrl`, `STATUS_LABEL`, `STATUS_ORDER`
- Produces:
  - `<Board jobs={Job[]} onSelect={(id: string) => void} />`
  - `<JobCard job={Job} onClick={() => void} />`
  - `App`이 selectedId 상태를 소유; Task 8의 `<JobDetail job onClose />`를 오버레이로 렌더 (Task 8 전까지는 자리표시 div)

- [ ] **Step 1: `web/src/components/JobCard.tsx` 작성**

```tsx
import { retryJob, fileUrl } from '../api'
import { STATUS_LABEL, STATUS_ORDER, type Job } from '../types'

const STALE_MS = 10 * 60 * 1000
const ACTIVE: Job['status'][] = ['analyzing', 'modeling', 'texturing', 'animating', 'rendering']

export default function JobCard({ job, onClick }: { job: Job; onClick: () => void }) {
  const thumb = job.status === 'done' && job.outputs.thumbnail
    ? fileUrl(job.id, job.outputs.thumbnail)
    : fileUrl(job.id, job.input)
  const stepIdx = STATUS_ORDER.indexOf(job.status)
  const pct = job.status === 'done' ? 100 : Math.max(5, (stepIdx / (STATUS_ORDER.length - 1)) * 100)
  const stale = ACTIVE.includes(job.status) && Date.now() - Date.parse(job.updatedAt) > STALE_MS

  return (
    <button
      onClick={onClick}
      className="text-left rounded-xl border border-zinc-700 bg-zinc-900 p-3 hover:border-violet-500 transition-colors"
    >
      <div className="aspect-square rounded-lg bg-[conic-gradient(#3f3f46_90deg,#27272a_90deg_180deg,#3f3f46_180deg_270deg,#27272a_270deg)] bg-[length:24px_24px] flex items-center justify-center overflow-hidden">
        <img src={thumb} alt={job.name} className="max-w-full max-h-full object-contain [image-rendering:pixelated]" />
      </div>
      <div className="mt-2 flex items-center justify-between">
        <span className="font-semibold">{job.name}</span>
        <span className={`text-xs px-2 py-0.5 rounded-full ${
          job.status === 'done' ? 'bg-emerald-900 text-emerald-300'
          : job.status === 'failed' ? 'bg-red-900 text-red-300'
          : 'bg-violet-900 text-violet-300'
        }`}>
          {STATUS_LABEL[job.status]}{stale && ' · 지연됨'}
        </span>
      </div>
      {job.status === 'failed' ? (
        <div className="mt-2 space-y-1">
          <p className="text-xs text-red-400 line-clamp-2">{job.error}</p>
          <span
            role="button"
            className="inline-block text-xs px-2 py-1 rounded bg-red-800 hover:bg-red-700"
            onClick={(e) => { e.stopPropagation(); retryJob(job.id) }}
          >
            재시도
          </span>
        </div>
      ) : job.status !== 'done' ? (
        <div className="mt-2">
          <div className="h-1.5 rounded bg-zinc-800 overflow-hidden">
            <div className="h-full bg-violet-500 transition-all" style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-1 text-xs text-zinc-400 truncate">{job.progress}</p>
        </div>
      ) : (
        <p className="mt-1 text-xs text-zinc-500">{job.animations.join(' · ') || 'idle'}</p>
      )}
    </button>
  )
}
```

- [ ] **Step 2: `web/src/components/Board.tsx` 작성**

```tsx
import { useRef, useState } from 'react'
import { uploadImage } from '../api'
import { useStatus } from '../hooks'
import type { Job } from '../types'
import JobCard from './JobCard'

function Light({ on, label }: { on: boolean; label: string }) {
  return (
    <span className="flex items-center gap-1.5 text-xs text-zinc-400">
      <span className={`w-2 h-2 rounded-full ${on ? 'bg-emerald-400' : 'bg-red-500'}`} />
      {label}
    </span>
  )
}

export default function Board({ jobs, onSelect }: { jobs: Job[]; onSelect: (id: string) => void }) {
  const status = useStatus()
  const fileRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')

  const handleFiles = async (files: FileList | null) => {
    if (!files?.length) return
    setError('')
    try {
      await uploadImage(files[0])
    } catch (e) {
      setError(e instanceof Error ? e.message : '업로드 실패')
    }
  }

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-6">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">👾 Monster Factory</h1>
        <div className="flex gap-4">
          <Light on={status.api} label="API" />
          <Light on={status.session} label="Claude 세션" />
          <Light on={status.blockbench} label="Blockbench" />
        </div>
      </header>

      <div
        onClick={() => fileRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); handleFiles(e.dataTransfer.files) }}
        className={`cursor-pointer rounded-xl border-2 border-dashed p-10 text-center transition-colors ${
          dragging ? 'border-violet-400 bg-violet-950/30' : 'border-zinc-700 hover:border-zinc-500'
        }`}
      >
        <p className="text-zinc-300">몬스터 그림을 드래그하거나 클릭해서 업로드</p>
        <p className="mt-1 text-xs text-zinc-500">PNG · JPG · WebP → 픽셀 3D 몬스터로 변환됩니다</p>
        {error && <p className="mt-2 text-sm text-red-400">{error}</p>}
        <input
          ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden
          onChange={(e) => { handleFiles(e.target.files); e.target.value = '' }}
        />
      </div>

      {!status.session && (
        <p className="text-sm text-amber-400">
          Claude 세션이 연결되지 않았습니다 — 업로드는 저장되고, 세션이 시작되면 자동으로 처리됩니다.
          (<code className="text-xs">claude --dangerously-load-development-channels server:monster-factory</code>)
        </p>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
        {jobs.map(job => <JobCard key={job.id} job={job} onClick={() => onSelect(job.id)} />)}
      </div>
      {jobs.length === 0 && <p className="text-center text-zinc-500">아직 몬스터가 없습니다</p>}
    </div>
  )
}
```

- [ ] **Step 3: `web/src/App.tsx` 교체**

```tsx
import { useState } from 'react'
import Board from './components/Board'
import { useJobs } from './hooks'

export default function App() {
  const jobs = useJobs()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = jobs.find(j => j.id === selectedId) ?? null

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <Board jobs={jobs} onSelect={setSelectedId} />
      {selected && (
        /* Task 8에서 JobDetail로 교체 */
        <div
          className="fixed inset-0 bg-black/70 flex items-center justify-center"
          onClick={() => setSelectedId(null)}
        >
          <div className="bg-zinc-900 rounded-xl p-6">{selected.name} — 상세는 다음 태스크</div>
        </div>
      )}
    </div>
  )
}
```

- [ ] **Step 4: 수동 검증**

터미널 1: `bun bridge/api.ts` / 터미널 2: `cd web && bun run dev` → 브라우저 http://localhost:5173

- 상태등 3개 표시 (API 초록, 나머지는 세션/Blockbench 상태에 따라)
- refs/slime.jpg 업로드 → 카드 즉시 등장(대기 뱃지, 원본 썸네일)
- `bun run build`도 통과 확인

확인 후 테스트 작업 정리: `rm -rf jobs/j_*`

- [ ] **Step 5: 커밋**

```bash
git add web/src
git commit -m "feat(web): 작업보드 + 업로드 + 상태등"
```

---

### Task 8: 카드 상세 — 영상·다운로드·채팅 (`JobDetail.tsx`, `VideoPanel.tsx`, `ChatPanel.tsx`)

**Files:**
- Create: `web/src/components/JobDetail.tsx`
- Create: `web/src/components/VideoPanel.tsx`
- Create: `web/src/components/ChatPanel.tsx`
- Modify: `web/src/App.tsx` (자리표시 → JobDetail)

**Interfaces:**
- Consumes: Task 6의 `sendChat`, `fileUrl`; Task 9의 `<ModelViewer job />` (이 태스크에서는 glTF 없을 때와 동일한 자리표시로 두고 Task 9에서 연결)
- Produces: `<JobDetail job={Job} onClose={() => void} />`

- [ ] **Step 1: `web/src/components/VideoPanel.tsx` 작성**

```tsx
import { fileUrl } from '../api'
import type { Job } from '../types'

const checker = 'bg-[conic-gradient(#3f3f46_90deg,#27272a_90deg_180deg,#3f3f46_180deg_270deg,#27272a_270deg)] bg-[length:24px_24px]'

export default function VideoPanel({ job }: { job: Job }) {
  const downloads: { label: string; name: string }[] = []
  if (job.outputs.bbmodel) downloads.push({ label: '.bbmodel', name: job.outputs.bbmodel })
  if (job.outputs.gltf) downloads.push({ label: '.gltf', name: job.outputs.gltf })
  for (const v of job.outputs.videos) {
    if (v.webm) downloads.push({ label: `${v.anim}.webm`, name: v.webm })
    if (v.gif) downloads.push({ label: `${v.anim}.gif`, name: v.gif })
  }

  return (
    <div className="space-y-4">
      <h3 className="font-semibold text-sm text-zinc-400">영상</h3>
      {job.outputs.videos.length === 0 && <p className="text-sm text-zinc-500">아직 렌더된 영상이 없습니다</p>}
      {job.outputs.videos.map(v => (
        <div key={v.anim} className="space-y-1">
          <p className="text-xs text-zinc-500">{v.anim}</p>
          {v.webm && (
            <div className={`rounded-lg overflow-hidden ${checker}`}>
              <video src={fileUrl(job.id, v.webm)} autoPlay loop muted playsInline className="w-full" />
            </div>
          )}
        </div>
      ))}
      <h3 className="font-semibold text-sm text-zinc-400 pt-2">다운로드</h3>
      <div className="flex flex-wrap gap-2">
        {downloads.map(d => (
          <a
            key={d.name} href={fileUrl(job.id, d.name)} download
            className="text-xs px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700"
          >
            {d.label}
          </a>
        ))}
        {downloads.length === 0 && <p className="text-sm text-zinc-500">완료되면 표시됩니다</p>}
      </div>
    </div>
  )
}
```

- [ ] **Step 2: `web/src/components/ChatPanel.tsx` 작성**

```tsx
import { useState } from 'react'
import { sendChat } from '../api'
import type { Job } from '../types'

export default function ChatPanel({ job }: { job: Job }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    const t = text.trim()
    if (!t || busy) return
    setBusy(true)
    try {
      await sendChat(job.id, t)
      setText('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col h-full">
      <h3 className="font-semibold text-sm text-zinc-400 mb-2">수정 요청</h3>
      <div className="flex-1 overflow-y-auto space-y-2 min-h-40">
        {job.chat.length === 0 && (
          <p className="text-sm text-zinc-500">"공격 모션 추가해줘" 처럼 요청해보세요</p>
        )}
        {job.chat.map(m => (
          <div
            key={m.id}
            className={`text-sm rounded-lg px-3 py-2 max-w-[85%] whitespace-pre-wrap ${
              m.role === 'user' ? 'ml-auto bg-violet-900/60' : 'bg-zinc-800'
            }`}
          >
            {m.text}
            {m.role === 'user' && !m.delivered && (
              <span className="block text-[10px] text-zinc-400 mt-1">세션 대기 중…</span>
            )}
          </div>
        ))}
      </div>
      <div className="mt-3 flex gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
          placeholder="예: 점프해서 내려찍는 공격 추가"
          className="flex-1 rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm outline-none focus:border-violet-500"
        />
        <button
          onClick={submit} disabled={busy}
          className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-sm"
        >
          전송
        </button>
      </div>
    </div>
  )
}
```

- [ ] **Step 3: `web/src/components/JobDetail.tsx` 작성**

```tsx
import type { Job } from '../types'
import { STATUS_LABEL } from '../types'
import ChatPanel from './ChatPanel'
import VideoPanel from './VideoPanel'

export default function JobDetail({ job, onClose }: { job: Job; onClose: () => void }) {
  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-10" onClick={onClose}>
      <div
        className="bg-zinc-900 border border-zinc-700 rounded-2xl w-full max-w-5xl max-h-[90vh] overflow-y-auto p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-bold">
            {job.name}
            <span className="ml-3 text-sm font-normal text-zinc-400">
              {STATUS_LABEL[job.status]} · {job.progress}
            </span>
          </h2>
          <button onClick={onClose} className="text-zinc-400 hover:text-white text-2xl leading-none">×</button>
        </div>
        {job.error && <p className="mb-4 text-sm text-red-400">{job.error}</p>}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="min-h-72 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-center">
            {/* Task 9에서 ModelViewer로 교체 */}
            <p className="text-sm text-zinc-500">3D 뷰어 (다음 태스크)</p>
          </div>
          <VideoPanel job={job} />
          <ChatPanel job={job} />
        </div>
      </div>
    </div>
  )
}
```

- [ ] **Step 4: `web/src/App.tsx`의 자리표시 오버레이를 교체**

```tsx
import { useState } from 'react'
import Board from './components/Board'
import JobDetail from './components/JobDetail'
import { useJobs } from './hooks'

export default function App() {
  const jobs = useJobs()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = jobs.find(j => j.id === selectedId) ?? null

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <Board jobs={jobs} onSelect={setSelectedId} />
      {selected && <JobDetail job={selected} onClose={() => setSelectedId(null)} />}
    </div>
  )
}
```

- [ ] **Step 5: 수동 검증**

API + Vite 실행 상태에서 기존 완료 작업이 없으므로, 검증용 가짜 완료 작업을 만든다:

```bash
mkdir -p jobs/j_manualtest
cp exports/slime_idle_alpha.webm jobs/j_manualtest/idle.webm
cp exports/slime_idle_alpha.gif jobs/j_manualtest/idle.gif
cp models/slime.bbmodel jobs/j_manualtest/model.bbmodel
cp refs/slime.jpg jobs/j_manualtest/input.jpg
cat > jobs/j_manualtest/job.json << 'EOF'
{
  "id": "j_manualtest", "name": "검증슬라임", "status": "done",
  "progress": "완료", "error": null,
  "createdAt": "2026-07-06T12:00:00Z", "updatedAt": "2026-07-06T12:05:00Z",
  "dispatchedAt": "2026-07-06T12:00:01Z", "input": "input.jpg",
  "animations": ["idle"],
  "outputs": {
    "bbmodel": "model.bbmodel",
    "videos": [{ "anim": "idle", "webm": "idle.webm", "gif": "idle.gif" }]
  },
  "chat": []
}
EOF
```

브라우저에서: 완료 카드 클릭 → 상세 모달에 idle 투명 WebM이 체커보드 위에서 재생, .bbmodel/.webm/.gif 다운로드 버튼 동작, 채팅 입력 시 말풍선 + "세션 대기 중…" 표시. `cd web && bun run build` 통과.

확인 후: `rm -rf jobs/j_manualtest`

- [ ] **Step 6: 커밋**

```bash
git add web/src
git commit -m "feat(web): 카드 상세 — 영상, 다운로드, 수정요청 채팅"
```

---

### Task 9: 3D 뷰어 (`ModelViewer.tsx`)

**Files:**
- Create: `web/src/components/ModelViewer.tsx`
- Modify: `web/src/components/JobDetail.tsx` (자리표시 → ModelViewer)

**Interfaces:**
- Consumes: Task 6의 `fileUrl`; three.js (`three`, `three/addons`)
- Produces: `<ModelViewer job={Job} />` — glTF 로드, 픽셀 보존(NearestFilter), OrbitControls, 애니메이션 선택·재생

- [ ] **Step 1: `web/src/components/ModelViewer.tsx` 작성**

```tsx
import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { fileUrl } from '../api'
import type { Job } from '../types'

export default function ModelViewer({ job }: { job: Job }) {
  const mountRef = useRef<HTMLDivElement>(null)
  const mixerRef = useRef<THREE.AnimationMixer | null>(null)
  const clipsRef = useRef<THREE.AnimationClip[]>([])
  const [clips, setClips] = useState<string[]>([])
  const [active, setActive] = useState('')
  const [failed, setFailed] = useState(false)
  const gltfName = job.outputs.gltf

  useEffect(() => {
    if (!gltfName || !mountRef.current) return
    const mount = mountRef.current
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(45, mount.clientWidth / mount.clientHeight, 0.1, 1000)
    camera.position.set(28, 20, -36)
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true })
    renderer.setPixelRatio(window.devicePixelRatio)
    renderer.setSize(mount.clientWidth, mount.clientHeight)
    mount.appendChild(renderer.domElement)

    scene.add(new THREE.AmbientLight(0xffffff, 1.6))
    const dir = new THREE.DirectionalLight(0xffffff, 1.2)
    dir.position.set(-30, 40, -30)
    scene.add(dir)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.target.set(0, 6, 0)
    controls.enableDamping = true

    const clock = new THREE.Clock()
    let disposed = false

    new GLTFLoader().load(
      fileUrl(job.id, gltfName),
      (gltf) => {
        if (disposed) return
        gltf.scene.traverse((o) => {
          const mesh = o as THREE.Mesh
          if (!mesh.isMesh) return
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
          for (const mat of mats as THREE.MeshStandardMaterial[]) {
            if (mat.map) {
              mat.map.magFilter = THREE.NearestFilter
              mat.map.minFilter = THREE.NearestFilter
              mat.map.needsUpdate = true
            }
          }
        })
        scene.add(gltf.scene)
        const mixer = new THREE.AnimationMixer(gltf.scene)
        mixerRef.current = mixer
        clipsRef.current = gltf.animations
        setClips(gltf.animations.map(a => a.name))
        if (gltf.animations[0]) {
          mixer.clipAction(gltf.animations[0]).play()
          setActive(gltf.animations[0].name)
        }
      },
      undefined,
      () => setFailed(true),
    )

    let raf = 0
    const animate = () => {
      raf = requestAnimationFrame(animate)
      mixerRef.current?.update(clock.getDelta())
      controls.update()
      renderer.render(scene, camera)
    }
    animate()

    const ro = new ResizeObserver(() => {
      camera.aspect = mount.clientWidth / mount.clientHeight
      camera.updateProjectionMatrix()
      renderer.setSize(mount.clientWidth, mount.clientHeight)
    })
    ro.observe(mount)

    return () => {
      disposed = true
      cancelAnimationFrame(raf)
      ro.disconnect()
      controls.dispose()
      renderer.dispose()
      mount.removeChild(renderer.domElement)
      mixerRef.current = null
      clipsRef.current = []
    }
  }, [job.id, gltfName])

  const selectClip = (name: string) => {
    const mixer = mixerRef.current
    const clip = clipsRef.current.find(c => c.name === name)
    if (!mixer || !clip) return
    mixer.stopAllAction()
    mixer.clipAction(clip).play()
    setActive(name)
  }

  if (!gltfName) {
    return (
      <div className="min-h-72 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-center">
        <p className="text-sm text-zinc-500">{failed ? '모델 로드 실패' : '완료되면 3D 미리보기가 표시됩니다'}</p>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <div ref={mountRef} className="h-72 rounded-xl bg-zinc-950 border border-zinc-800 overflow-hidden" />
      {clips.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {clips.map(name => (
            <button
              key={name}
              onClick={() => selectClip(name)}
              className={`text-xs px-2.5 py-1 rounded-full border ${
                active === name
                  ? 'bg-violet-600 border-violet-500'
                  : 'bg-zinc-800 border-zinc-700 hover:border-zinc-500'
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
```

- [ ] **Step 2: `JobDetail.tsx`의 자리표시를 교체**

`JobDetail.tsx`에서 자리표시 div를 삭제하고:

```tsx
import ModelViewer from './ModelViewer'
```

그리드 첫 칸을 `<ModelViewer job={job} />`로 교체.

- [ ] **Step 3: 수동 검증**

glTF가 아직 없으므로 Blockbench(슬라임 모델 열림)에서 glTF를 한 번 뽑아 검증한다:

```bash
mkdir -p jobs/j_manualtest && python3 tools/bb.py export_model \
  '{"codec":"gltf","path":"/home/hidi/dev/sub-torder/jobs/j_manualtest/model.gltf"}'
```

Task 8 Step 5의 job.json을 다시 만들되 `"outputs"`에 `"gltf": "model.gltf"` 추가. 브라우저 상세에서: 슬라임 3D 표시(픽셀 선명 = NearestFilter 동작), 마우스 회전, 애니메이션 버튼(idle/attack/slam) 전환 재생. `cd web && bun run build` 통과. (Blockbench가 꺼져 있으면 이 검증은 Task 10 E2E로 미룬다.)

확인 후: `rm -rf jobs/j_manualtest`

- [ ] **Step 4: 커밋**

```bash
git add web/src
git commit -m "feat(web): three.js glTF 뷰어 — 픽셀 보존 + 애니메이션 재생"
```

---

### Task 10: E2E — 슬라임 전체 파이프라인

**Files:**
- Modify: (발견되는 버그 수정만)

**Interfaces:**
- Consumes: 전부
- Produces: 완성 기준 충족 확인 — "refs/slime.jpg 업로드 → 완료까지 전체 파이프라인 통과"

- [ ] **Step 1: 전체 스택 기동**

1. Blockbench 데스크톱 실행 (MCP 플러그인 :4000)
2. 터미널 1: `bun bridge/api.ts`
3. 터미널 2: `cd web && bun run dev`
4. 터미널 3: `claude --dangerously-skip-permissions --dangerously-load-development-channels server:monster-factory`
   (권한 프롬프트로 파이프라인이 멈추지 않도록. 신뢰 환경 전제 — 본인 로컬 전용)

- [ ] **Step 2: 신규 생성 E2E**

브라우저 http://localhost:5173 에서 `refs/slime.jpg` 업로드 후 관찰:

- [ ] 카드 등장, 상태등 3개 모두 초록
- [ ] status가 analyzing → modeling → texturing → animating → rendering → done으로 진행 (SSE 실시간)
- [ ] 완료 후: 3D 뷰어에 픽셀 슬라임 + idle 재생, 투명 WebM 재생, .bbmodel/.gltf/영상 다운로드 동작
- [ ] `jobs/<id>/`에 blueprint.md, model.bbmodel, model.gltf, idle.webm, idle.gif, thumb.png 존재

- [ ] **Step 3: 수정 요청 E2E**

카드 채팅에 "점프해서 내려찍는 공격 모션 추가해줘" 전송 후 관찰:

- [ ] 세션이 이벤트 수신, 기존 모델에 애니메이션 추가
- [ ] 새 영상이 카드 상세에 추가되고 3D 뷰어 애니메이션 버튼에 새 클립 등장
- [ ] reply가 채팅에 표시됨

- [ ] **Step 4: 복구 시나리오 확인**

- [ ] 세션을 끈 채 업로드 → 카드가 queued 유지 + 경고 문구 → 세션 시작 시 자동 처리됨
- [ ] (선택) 진행 중 작업 하나를 강제로 failed로 만들고 재시도 버튼 동작 확인

- [ ] **Step 5: 발견된 수정사항 커밋 + 마무리**

```bash
git add -A
git commit -m "fix: E2E에서 발견된 문제 수정"
```

`.gitignore`에 `jobs/`가 이미 있으므로 E2E 산출물은 커밋되지 않는다. E2E 통과가 이 프로젝트의 완성 기준이다.
