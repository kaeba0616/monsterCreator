import { useEffect, useRef, useState } from 'react'
import { sendChat } from '../api'
import type { Job } from '../types'

export default function ChatPanel({ job }: { job: Job }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [failMsg, setFailMsg] = useState('')
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'nearest' })
  }, [job.chat.length])

  const submit = async () => {
    const t = text.trim()
    if (!t || busy) return
    setBusy(true)
    setFailMsg('')
    try {
      await sendChat(job.id, t)
      setText('')
    } catch (err) {
      setFailMsg(err instanceof Error && err.message ? err.message : '전송 실패 — 서버 상태를 확인하세요')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col h-full">
      <h3 className="font-semibold text-sm text-zinc-400 mb-2">수정 요청</h3>
      <div className="flex-1 overflow-y-auto space-y-2 min-h-40">
        {job.chat.length === 0 && (
          <p className="text-sm text-zinc-500">"공격 모션 추가해줘" 처럼 요청해보세요</p>
        )}
        {job.chat.map(m => (
          <div
            key={m.id}
            className={`text-sm rounded-lg px-3 py-2 max-w-[85%] whitespace-pre-wrap ${
              m.role === 'user' ? 'ml-auto bg-violet-900/60' : 'bg-zinc-800'
            }`}
          >
            {m.text}
            {m.role === 'user' && !m.delivered && (
              <span className="block text-[10px] text-zinc-400 mt-1">세션 대기 중…</span>
            )}
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
      <div className="mt-3 flex gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && submit()}
          placeholder="예: 점프해서 내려찍는 공격 추가"
          className="flex-1 rounded-lg bg-zinc-800 border border-zinc-700 px-3 py-2 text-sm outline-none focus:border-violet-500"
        />
        <button
          onClick={submit} disabled={busy}
          className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-sm"
        >
          전송
        </button>
      </div>
      {failMsg && <p className="mt-1 text-xs text-red-400">{failMsg}</p>}
    </div>
  )
}
