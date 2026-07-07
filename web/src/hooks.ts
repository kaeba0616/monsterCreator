import { useEffect, useMemo, useState } from 'react'
import type { Job } from './types'

export function useJobs(): Job[] {
  const [byId, setById] = useState<Record<string, Job>>({})

  useEffect(() => {
    let es: EventSource | null = null
    let retry: ReturnType<typeof setTimeout> | undefined
    let alive = true
    let lastMsg = Date.now()

    const connect = () => {
      if (!alive) return
      lastMsg = Date.now()
      es = new EventSource('/api/events')
      const touch = () => { lastMsg = Date.now() }
      es.addEventListener('ping', touch)
      es.addEventListener('snapshot', (e) => {
        touch()
        const list: Job[] = JSON.parse((e as MessageEvent).data)
        setById(Object.fromEntries(list.map(j => [j.id, j])))
      })
      es.addEventListener('job', (e) => {
        touch()
        const job: Job = JSON.parse((e as MessageEvent).data)
        setById(prev => ({ ...prev, [job.id]: job }))
      })
      es.addEventListener('job-deleted', (e) => {
        touch()
        const { id }: { id: string } = JSON.parse((e as MessageEvent).data)
        setById(prev => {
          const { [id]: _, ...rest } = prev
          return rest
        })
      })
      // 서버 재시작 등으로 연결이 영구 종료되면 브라우저는 재시도하지 않는다 —
      // 3초 후 새 EventSource로 재연결하고, 접속 시 snapshot이 놓친 변경을 복구한다
      es.onerror = () => {
        if (es?.readyState === EventSource.CLOSED) {
          es.close()
          clearTimeout(retry)
          retry = setTimeout(connect, 3000)
        }
      }
    }

    connect()
    // 프록시가 죽은 백엔드 연결을 열어둔 채 방치하면 onerror가 영영 안 온다 —
    // 서버 ping(5초 간격)이 12초간 끊기면 죽은 연결로 보고 강제 재접속
    const watchdog = setInterval(() => {
      if (Date.now() - lastMsg > 12_000) {
        es?.close()
        connect()
      }
    }, 4_000)

    return () => { alive = false; clearTimeout(retry); clearInterval(watchdog); es?.close() }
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
