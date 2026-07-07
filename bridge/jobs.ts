import { watch } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'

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

export type DeleteResult = 'deleted' | 'not_found' | 'active'

export async function deleteJob(id: string): Promise<DeleteResult> {
  if (!id.startsWith('j_') || basename(id) !== id) return 'not_found'
  const job = await getJob(id)
  if (!job) return 'not_found'
  if (job.status !== 'done' && job.status !== 'failed') return 'active'
  await rm(join(jobsDir(), id), { recursive: true, force: true })
  return 'deleted'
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

// 디스패치 후 이 시간이 지나도 여전히 queued면 알림이 유실된 것으로 보고 재디스패치한다.
// 세션이 작업을 집으면 첫 단계에서 status가 'analyzing'으로 바뀌므로, queued로 남아
// 있다는 건 아무도 처리를 시작하지 않았다는 뜻이다.
const REDISPATCH_STALE_MS = 90_000

export async function scanPending(now = Date.now()): Promise<PendingEvent[]> {
  const out: PendingEvent[] = []
  for (const job of await listJobs()) {
    if (job.status === 'queued') {
      const dispatched = job.dispatchedAt ? Date.parse(job.dispatchedAt) : NaN
      const stale = Number.isNaN(dispatched) || now - dispatched > REDISPATCH_STALE_MS
      if (stale) out.push({ kind: 'new_job', job })
    }
    for (const message of job.chat) {
      if (message.role === 'user' && !message.delivered) out.push({ kind: 'chat', job, message })
    }
  }
  return out
}

export function watchJobs(onChange: (jobId: string) => void): () => void {
  // recursive fs.watch는 Bun/Linux에서 프로세스에 따라 조용히 이벤트를 흘리므로
  // 저지연 가속용으로만 쓰고, 1초 updatedAt 폴링이 전달을 보장한다
  let closeWatcher = () => {}
  try {
    const watcher = watch(jobsDir(), { recursive: true }, (_event, filename) => {
      if (typeof filename === 'string' && filename.endsWith('job.json')) {
        onChange(filename.split(sep)[0])
      }
    })
    closeWatcher = () => watcher.close()
  } catch {
    // watch 미지원 환경: 폴링만으로 동작
  }
  const seen = new Map<string, string>()
  const timer = setInterval(async () => {
    for (const job of await listJobs()) {
      if (seen.get(job.id) !== job.updatedAt) {
        seen.set(job.id, job.updatedAt)
        onChange(job.id)
      }
    }
  }, 1000)
  return () => { closeWatcher(); clearInterval(timer) }
}
