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
  pid: number,
  state: AgentSessionState,
  started_at: string,
  last_seen_at: string
}

export type UpstreamEvent = {
  type: 'event',
  session_id: string,
  seq: Seq,
  kind: EventKind,
  payload: unknown
}

export type UpStream = UpstreamEvent |
  { type: 'worker_exited', session_id: string, pid: number, exit_code: number | null, signal: string | null }
| { type: 'heartbeat', at: string, sessions: number, load: LoadSummary }
| { type: 'snapshot', at: string, sessions: SessionSummary[] }


export type EnsureSessionBody = {
  req_id: string,
  session_id: string,
  user_id: string,
  workspace_id: string
}

export type EnsureSessionResponse = {
  req_id: string,
  ok: true,
  pid: number,
  reused: boolean
}

export type PromptBody = {
  req_id: string,
  text: string,
  behavior?: 'new' | 'steer' | 'follow_up',
  client_message_id?: string
}



