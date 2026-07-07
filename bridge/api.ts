import { stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  appendChat, createJob, deleteJob, getJob, jobsDir, listJobs, updateJob, watchJobs, type Job,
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
  if (image.size > 10 * 1024 * 1024) return json({ error: '이미지가 너무 큽니다 (최대 10MB)' }, 400)
  const ext = EXT_BY_MIME[image.type]
  if (!ext) return json({ error: `지원하지 않는 형식: ${image.type}` }, 400)
  const rawName = form.get('name')
  const name = (typeof rawName === 'string' && rawName) || image.name.replace(/\.[^.]+$/, '') || '이름없음'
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

  if (!action && req.method === 'DELETE') {
    const result = await deleteJob(id)
    if (result === 'not_found') return json({ error: 'not found' }, 404)
    if (result === 'active') return json({ error: '작업이 진행 중입니다 — 완료 후 삭제할 수 있습니다' }, 409)
    broadcast('job-deleted', { id })
    return new Response(null, { status: 204 })
  }

  if (action === 'chat' && req.method === 'POST') {
    const { text } = (await req.json()) as { text?: string }
    if (!text?.trim()) return json({ error: 'text가 필요합니다' }, 400)
    const job = await getJob(id)
    if (!job) return json({ error: 'not found' }, 404)
    if (job.status !== 'done' && job.status !== 'failed') {
      return json({ error: '작업이 진행 중입니다 — 완료 후 수정 요청을 보내주세요' }, 409)
    }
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
  // 프록시가 백엔드 사망을 클라이언트에 전파하지 않으므로, 주기 ping으로
  // 클라이언트 워치독이 죽은 연결을 감지해 재접속할 수 있게 한다
  setInterval(() => broadcast('ping', Date.now()), 5_000)
  return server
}

if (import.meta.main) {
  const server = startServer()
  console.log(`monster-factory API: http://127.0.0.1:${server.port}`)
}
