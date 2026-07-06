import { useState } from 'react'
import Board from './components/Board'
import JobDetail from './components/JobDetail'
import { useJobs } from './hooks'

export default function App() {
  const jobs = useJobs()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = jobs.find(j => j.id === selectedId) ?? null

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <Board jobs={jobs} onSelect={setSelectedId} />
      {selected && <JobDetail job={selected} onClose={() => setSelectedId(null)} />}
    </div>
  )
}
