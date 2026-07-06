import { useState } from 'react'
import Board from './components/Board'
import { useJobs } from './hooks'

export default function App() {
  const jobs = useJobs()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = jobs.find(j => j.id === selectedId) ?? null

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <Board jobs={jobs} onSelect={setSelectedId} />
      {selected && (
        /* Task 8에서 JobDetail로 교체 */
        <div
          className="fixed inset-0 bg-black/70 flex items-center justify-center"
          onClick={() => setSelectedId(null)}
        >
          <div className="bg-zinc-900 rounded-xl p-6">{selected.name} — 상세는 다음 태스크</div>
        </div>
      )}
    </div>
  )
}
