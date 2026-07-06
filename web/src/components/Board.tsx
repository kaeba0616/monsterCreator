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
