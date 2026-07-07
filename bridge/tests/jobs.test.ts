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

  test('deleteJob: removes terminal job directory', async () => {
    const job = await store.createJob(PNG, 'png', '지울것')
    await store.updateJob(job.id, { status: 'done' })
    expect(await store.deleteJob(job.id)).toBe('deleted')
    expect(await store.getJob(job.id)).toBeNull()
    const list = await store.listJobs()
    expect(list.some(j => j.id === job.id)).toBe(false)
  })

  test('deleteJob: rejects active job', async () => {
    const job = await store.createJob(PNG, 'png', '작업중')
    await store.updateJob(job.id, { status: 'modeling' })
    expect(await store.deleteJob(job.id)).toBe('active')
    expect(await store.getJob(job.id)).not.toBeNull()
  })

  test('deleteJob: not_found for missing or invalid id', async () => {
    expect(await store.deleteJob('j_none')).toBe('not_found')
    expect(await store.deleteJob('../refs')).toBe('not_found')
    expect(await store.deleteJob('j_x/../..')).toBe('not_found')
  })

  test('watchJobs: polling backstop fires onChange without watch events', async () => {
    const fired: string[] = []
    const stop = store.watchJobs(id => fired.push(id))
    try {
      const job = await store.createJob(PNG, 'png', '감시대상')
      await new Promise(r => setTimeout(r, 1500))
      expect(fired).toContain(job.id)
    } finally {
      stop()
    }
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

  test('scanPending: re-dispatches a queued job whose dispatch went stale', async () => {
    const job = await store.createJob(PNG, 'png', '고아')
    const dispatchedAt = new Date('2020-01-01T00:00:00Z').toISOString()
    await store.updateJob(job.id, { dispatchedAt })
    const t = Date.parse(dispatchedAt)

    // 방금 디스패치됨 → 재디스패치 안 함
    let pending = await store.scanPending(t + 10_000)
    expect(pending.some(p => p.kind === 'new_job' && p.job.id === job.id)).toBe(false)

    // 90초 넘게 queued로 방치 → 재디스패치
    pending = await store.scanPending(t + 120_000)
    expect(pending.some(p => p.kind === 'new_job' && p.job.id === job.id)).toBe(true)

    // 세션이 집어서 status가 바뀌면 오래돼도 재디스패치 안 함
    await store.updateJob(job.id, { status: 'analyzing' })
    pending = await store.scanPending(t + 120_000)
    expect(pending.some(p => p.kind === 'new_job' && p.job.id === job.id)).toBe(false)
  })
})
