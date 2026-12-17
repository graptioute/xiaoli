export type Seq = number

export type AgentSessionState = 'idle' | 'running' | 'stopping' | 'failed'

export type EventKind = 'status' | 'assistant_delta' | 'thinking_delta' | 'tool_start' | 'tool_update' | 'tool_end' | 'usage' | 'title' | 'queue' | 'error' | 'done'

export type LoadSummary = {
  sessions: number,
  max_sessions: number,
  load1: number,
  free_bytes: number
}

export type SessionSummary = {
  session_id: string,
  user_id: string,
  epoch: string,
  pid: number,
  state: AgentSessionState,
  started_at: string,
  last_seen_at: string
}

export type AgentStatusResponse = {
  at: string,
  load: LoadSummary,
  sessions: SessionSummary[]
}

export type UpstreamEvent = {
  type: 'event',
  session_id: string,
  epoch: string,
  seq: Seq,
  kind: EventKind,
  payload: unknown
}

export type SessionClientFrame =
  | {
      type: 'prompt',
      req_id: string,
      text: string,
      behavior?: 'new' | 'steer' | 'follow_up',
      client_message_id?: string
    }
  | { type: 'abort', req_id: string }
  | { type: 'compact', req_id: string }
  | { type: 'set_model', req_id: string, model: string, thinking?: string }
  | { type: 'shutdown', req_id: string }

export type SessionServerFrame =
  | UpstreamEvent
  | {
      type: 'session_snapshot',
      session_id: string,
      epoch: string,
      summary: SessionSummary,
      latest_seq: Seq
    }
  | {
      type: 'ack',
      session_id: string,
      epoch: string,
      req_id: string,
      ok: boolean,
      error?: string
    }
  | {
      type: 'result',
      session_id: string,
      epoch: string,
      req_id: string,
      ok: boolean,
      error?: string
    }
  | {
      type: 'worker_exited',
      session_id: string,
      epoch: string,
      pid: number,
      exit_code: number | null,
      signal: string | null
    }


export type EnsureSessionBody = {
  req_id: string,
  session_id: string,
  user_id: string,
  workspace_id: string,
  session_file?: string | null
}

export type EnsureSessionResponse = {
  req_id: string,
  ok: true,
  pid: number,
  epoch: string,
  reused: boolean,
  session_file: string,
  pi_session_id: string
}

export type SessionToolCallPart = {
  type: 'tool',
  callId: string,
  name: string,
  args: unknown,
  status: 'running' | 'done' | 'error',
  durationMs: number | null,
  result: unknown
}

export type SessionAssistantPart =
  | { type: 'thinking', text: string }
  | { type: 'text', text: string }
  | SessionToolCallPart
  | { type: 'error', message: string }

export type SessionMessageView = {
  id: string,
  role: 'user' | 'assistant',
  createdAt: string,
  text?: string,
  parts?: SessionAssistantPart[],
  aborted?: boolean
}

export type AgentSessionMessagesResponse = {
  messages: SessionMessageView[],
  has_more: boolean,
  next_before: string | null
}



