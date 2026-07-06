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
    es.addEventListener('job-deleted', (e) => {
      const { id }: { id: string } = JSON.parse((e as MessageEvent).data)
      setById(prev => {
        const { [id]: _, ...rest } = prev
        return rest
      })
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
