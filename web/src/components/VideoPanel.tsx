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
