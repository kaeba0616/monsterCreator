export type JobStatus =
  | 'queued' | 'analyzing' | 'modeling' | 'texturing'
  | 'animating' | 'rendering' | 'done' | 'failed'

export interface ChatMessage {
  id: string
  role: 'user' | 'claude'
  text: string
  at: string
  delivered: boolean
}

export interface VideoOutput { anim: string; webm?: string; gif?: string }

export interface JobOutputs {
  thumbnail?: string
  gltf?: string
  bbmodel?: string
  videos: VideoOutput[]
}

export interface Job {
  id: string
  name: string
  status: JobStatus
  progress: string
  error: string | null
  createdAt: string
  updatedAt: string
  dispatchedAt: string | null
  input: string
  animations: string[]
  outputs: JobOutputs
  chat: ChatMessage[]
}

export const STATUS_LABEL: Record<JobStatus, string> = {
  queued: '대기', analyzing: '분석', modeling: '모델링', texturing: '텍스처',
  animating: '애니메이션', rendering: '렌더링', done: '완료', failed: '실패',
}

export const STATUS_ORDER: JobStatus[] = [
  'queued', 'analyzing', 'modeling', 'texturing', 'animating', 'rendering', 'done',
]
