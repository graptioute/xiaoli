import { apiRequest } from './http.ts'
import type { SendMessageInput, SendMessageResult, SessionView } from './types.ts'

export async function listSessions(workspaceId: string): Promise<SessionView[]> {
  const res = await apiRequest<{ sessions: SessionView[] }>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/sessions`,
  )
  return res.sessions
}

export async function createSession(workspaceId: string, title?: string): Promise<SessionView> {
  const res = await apiRequest<{ session: SessionView }>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/sessions`,
    {
      method: 'POST',
      data: title ? { title } : {},
    },
  )
  return res.session
}

export async function getSession(sessionId: string): Promise<SessionView> {
  const res = await apiRequest<{ session: SessionView }>(
    `/api/sessions/${encodeURIComponent(sessionId)}`,
  )
  return res.session
}

export async function sendMessage(
  sessionId: string,
  input: SendMessageInput,
): Promise<SendMessageResult> {
  return apiRequest<SendMessageResult>(
    `/api/sessions/${encodeURIComponent(sessionId)}/messages`,
    {
      method: 'POST',
      data: input,
    },
  )
}

export async function abortSession(sessionId: string): Promise<void> {
  await apiRequest<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(sessionId)}/abort`, {
    method: 'POST',
  })
}
