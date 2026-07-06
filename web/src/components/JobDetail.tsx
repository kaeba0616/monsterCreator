import type { Job } from '../types'
import { STATUS_LABEL } from '../types'
import ChatPanel from './ChatPanel'
import VideoPanel from './VideoPanel'

export default function JobDetail({ job, onClose }: { job: Job; onClose: () => void }) {
  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-10" onClick={onClose}>
      <div
        className="bg-zinc-900 border border-zinc-700 rounded-2xl w-full max-w-5xl max-h-[90vh] overflow-y-auto p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-bold">
            {job.name}
            <span className="ml-3 text-sm font-normal text-zinc-400">
              {STATUS_LABEL[job.status]} · {job.progress}
            </span>
          </h2>
          <button onClick={onClose} className="text-zinc-400 hover:text-white text-2xl leading-none">×</button>
        </div>
        {job.error && <p className="mb-4 text-sm text-red-400">{job.error}</p>}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="min-h-72 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-center">
            {/* Task 9에서 ModelViewer로 교체 */}
            <p className="text-sm text-zinc-500">3D 뷰어 (다음 태스크)</p>
          </div>
          <VideoPanel job={job} />
          <ChatPanel job={job} />
        </div>
      </div>
    </div>
  )
}
