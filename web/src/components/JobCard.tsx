import { useEffect, useRef, useState } from 'react'
import { deleteJob, retryJob, fileUrl } from '../api'
import { STATUS_LABEL, STATUS_ORDER, type Job } from '../types'

const STALE_MS = 10 * 60 * 1000
const ACTIVE: Job['status'][] = ['analyzing', 'modeling', 'texturing', 'animating', 'rendering']

function DeleteButton({ jobId, onError }: { jobId: string; onError: (msg: string) => void }) {
  const [armed, setArmed] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>()

  useEffect(() => () => clearTimeout(timer.current), [])

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!armed) {
      setArmed(true)
      timer.current = setTimeout(() => setArmed(false), 3000)
      return
    }
    clearTimeout(timer.current)
    setArmed(false)
    try {
      await deleteJob(jobId)
    } catch (err) {
      onError(err instanceof Error ? err.message : '삭제 실패')
    }
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      onBlur={() => { clearTimeout(timer.current); setArmed(false) }}
      className={`text-xs px-2 py-1 rounded transition-colors ${
        armed ? 'bg-red-700 hover:bg-red-600 text-white' : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-400'
      }`}
    >
      {armed ? '정말 삭제?' : '삭제'}
    </button>
  )
}

export default function JobCard({ job, onClick }: { job: Job; onClick: () => void }) {
  const [retryFailed, setRetryFailed] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const thumb = job.status === 'done' && job.outputs.thumbnail
    ? fileUrl(job.id, job.outputs.thumbnail)
    : fileUrl(job.id, job.input)
  const stepIdx = STATUS_ORDER.indexOf(job.status)
  const pct = job.status === 'done' ? 100 : Math.max(5, (stepIdx / (STATUS_ORDER.length - 1)) * 100)
  const stale = ACTIVE.includes(job.status) && Date.now() - Date.parse(job.updatedAt) > STALE_MS

  const handleRetry = async (e: React.MouseEvent) => {
    e.stopPropagation()
    setRetryFailed(false)
    try {
      await retryJob(job.id)
    } catch {
      setRetryFailed(true)
    }
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onClick()
        }
      }}
      className="cursor-pointer text-left rounded-xl border border-zinc-700 bg-zinc-900 p-3 hover:border-violet-500 transition-colors"
    >
      <div className="aspect-square rounded-lg bg-[conic-gradient(#3f3f46_90deg,#27272a_90deg_180deg,#3f3f46_180deg_270deg,#27272a_270deg)] bg-[length:24px_24px] flex items-center justify-center overflow-hidden">
        <img
          src={thumb} alt={job.name}
          className="max-w-full max-h-full object-contain [image-rendering:pixelated]"
          onError={(e) => { e.currentTarget.style.display = 'none' }}
        />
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
          <div className="flex items-center gap-1">
            <button
              type="button"
              className="text-xs px-2 py-1 rounded bg-red-800 hover:bg-red-700"
              onClick={handleRetry}
            >
              재시도
            </button>
            <DeleteButton jobId={job.id} onError={setDeleteError} />
          </div>
          {retryFailed && <p className="text-xs text-red-400">재시도 요청 실패 — 서버 상태를 확인하세요</p>}
        </div>
      ) : job.status !== 'done' ? (
        <div className="mt-2">
          <div className="h-1.5 rounded bg-zinc-800 overflow-hidden">
            <div className="h-full bg-violet-500 transition-all" style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-1 text-xs text-zinc-400 truncate">{job.progress}</p>
        </div>
      ) : (
        <div className="mt-1 flex items-center justify-between gap-1">
          <p className="text-xs text-zinc-500 truncate">{job.animations.join(' · ') || 'idle'}</p>
          <DeleteButton jobId={job.id} onError={setDeleteError} />
        </div>
      )}
      {deleteError && <p className="mt-1 text-xs text-red-400">{deleteError}</p>}
    </div>
  )
}
