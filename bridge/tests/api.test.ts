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
    const store = await import('../jobs')
    await store.updateJob(job.id, { status: 'done' })
    const res = await fetch(`${base}/api/jobs/${job.id}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '날개 크게' }),
    })
    const updated = await res.json()
    expect(updated.chat.at(-1).text).toBe('날개 크게')
    expect(updated.chat.at(-1).delivered).toBe(false)
  })

  test('POST chat on active job returns 409', async () => {
    const job = await (await upload()).json()
    const res = await fetch(`${base}/api/jobs/${job.id}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '날개 크게' }),
    })
    expect(res.status).toBe(409)
  })

  test('POST /api/jobs rejects images over 10MB', async () => {
    const fd = new FormData()
    fd.append('image', new File([new Uint8Array(11 * 1024 * 1024)], 'big.png', { type: 'image/png' }))
    const res = await fetch(`${base}/api/jobs`, { method: 'POST', body: fd })
    expect(res.status).toBe(400)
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

  test('DELETE /api/jobs/:id removes terminal job', async () => {
    const job = await (await upload('삭제대상')).json()
    const store = await import('../jobs')
    await store.updateJob(job.id, { status: 'done' })
    const res = await fetch(`${base}/api/jobs/${job.id}`, { method: 'DELETE' })
    expect(res.status).toBe(204)
    expect((await fetch(`${base}/api/jobs/${job.id}`)).status).toBe(404)
  })

  test('DELETE /api/jobs/:id returns 409 for active job', async () => {
    const job = await (await upload('작업중')).json()
    const store = await import('../jobs')
    await store.updateJob(job.id, { status: 'rendering' })
    const res = await fetch(`${base}/api/jobs/${job.id}`, { method: 'DELETE' })
    expect(res.status).toBe(409)
    expect((await fetch(`${base}/api/jobs/${job.id}`)).status).toBe(200)
  })

  test('DELETE /api/jobs/:id returns 404 for missing job', async () => {
    expect((await fetch(`${base}/api/jobs/j_none`, { method: 'DELETE' })).status).toBe(404)
  })

  test('GET /api/status reports api up', async () => {
    const status = await (await fetch(`${base}/api/status`)).json()
    expect(status.api).toBe(true)
    expect(typeof status.session).toBe('boolean')
    expect(typeof status.blockbench).toBe('boolean')
  })
})
