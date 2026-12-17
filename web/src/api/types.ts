export type UserRole = 'admin' | 'member'

export type PublicUser = {
  id: string
  username: string
  displayName: string
  role: UserRole
  mustChangePassword: boolean
}

export type WorkspaceView = {
  id: string
  name: string
  slug: string
  description: string | null
  defaultModel: string | null
  defaultThinking: string | null
  status: string
  createdAt: string
  updatedAt: string
}

export type SessionView = {
  id: string
  workspaceId: string
  title: string
  status: string
  model: string | null
  thinking: string | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}

export type MessageBehavior = 'new' | 'steer' | 'follow_up'

export type SendMessageInput = {
  text: string
  behavior?: MessageBehavior
  clientMessageId?: string
}

export type SendMessageResult = {
  accepted: boolean
  duplicated: boolean
  reqId: string | null
}

export type SseEventKind =
  | 'status'
  | 'assistant_delta'
  | 'thinking_delta'
  | 'tool_start'
  | 'tool_update'
  | 'tool_end'
  | 'usage'
  | 'title'
  | 'queue'
  | 'error'
  | 'done'

export type SseSnapshotData = {
  sessionId: string
  status: string
  model: string | null
  thinking: string | null
  latestSeq: number
}

export type SseEventEnvelope<T = unknown> = {
  sessionId: string
  seq: number
  kind: SseEventKind
  payload: T
}

export type ToolCallPart = {
  type: 'tool'
  callId: string
  name: string
  args: unknown
  status: 'running' | 'done' | 'error'
  durationMs: number | null
  result: unknown
}

export type AssistantPart =
  | { type: 'thinking'; text: string }
  | { type: 'text'; text: string }
  | ToolCallPart
  | { type: 'error'; message: string }

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  createdAt: string
  text?: string
  behavior?: MessageBehavior
  parts?: AssistantPart[]
  streaming?: boolean
  aborted?: boolean
}

export type QueueState = {
  steering: string[]
  followUp: string[]
}

export type SessionMessagesPage = {
  messages: ChatMessage[]
  hasMore: boolean
  nextBefore: string | null
}
