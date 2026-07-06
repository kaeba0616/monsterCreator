import type { Job } from './types'

async function expectOk(res: Response): Promise<Job> {
  if (!res.ok) {
    const body = await res.text()
    let msg = body
    try { msg = JSON.parse(body).error ?? body } catch { /* plain text */ }
    throw new Error(msg)
  }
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

export async function deleteJob(id: string): Promise<void> {
  const res = await fetch(`/api/jobs/${id}`, { method: 'DELETE' })
  if (!res.ok) {
    const body = await res.text()
    let msg = body
    try { msg = JSON.parse(body).error ?? body } catch { /* plain text */ }
    throw new Error(msg)
  }
}

export const fileUrl = (id: string, name: string) =>
  `/api/jobs/${id}/files/${encodeURIComponent(name)}`
