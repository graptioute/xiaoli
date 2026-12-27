import { apiRequest } from './http.ts'
import type {
	SendMessageInput,
	SendMessageResult,
	SessionMessagesPage,
	SessionView,
	ThinkingLevel
} from './types.ts'

export type SessionArchiveFilter = 'exclude' | 'include' | 'only'

export type UpdateSessionInput = {
	title?: string
	pinned?: boolean
	archived?: boolean
}

export type CreateSessionInput = {
	title?: string
	modelId?: string
	thinking?: ThinkingLevel | null
}

export type UpdateSessionModelInput = {
	modelId: string
	thinking?: ThinkingLevel | null
}

export async function listSessions(
	workspaceId: string,
	options?: { archived?: SessionArchiveFilter }
): Promise<SessionView[]> {
	const query = options?.archived ? `?archived=${encodeURIComponent(options.archived)}` : ''
	const res = await apiRequest<{ sessions: SessionView[] }>(
		`/api/workspaces/${encodeURIComponent(workspaceId)}/sessions${query}`
	)
	return res.sessions
}

export async function updateSession(
	sessionId: string,
	input: UpdateSessionInput
): Promise<SessionView> {
	const res = await apiRequest<{ session: SessionView }>(
		`/api/sessions/${encodeURIComponent(sessionId)}`,
		{
			method: 'PATCH',
			data: input
		}
	)
	return res.session
}

export async function createSession(
	workspaceId: string,
	input?: CreateSessionInput
): Promise<SessionView> {
	const data: CreateSessionInput = {}
	if (input?.title) data.title = input.title
	if (input?.modelId) data.modelId = input.modelId
	if (input?.thinking !== undefined) data.thinking = input.thinking
	const res = await apiRequest<{ session: SessionView }>(
		`/api/workspaces/${encodeURIComponent(workspaceId)}/sessions`,
		{
			method: 'POST',
			data
		}
	)
	return res.session
}

export async function updateSessionModel(
	sessionId: string,
	input: UpdateSessionModelInput
): Promise<SessionView> {
	const res = await apiRequest<{ session: SessionView }>(
		`/api/sessions/${encodeURIComponent(sessionId)}/model`,
		{
			method: 'PATCH',
			data: input
		}
	)
	return res.session
}

export async function getSession(sessionId: string): Promise<SessionView> {
	const res = await apiRequest<{ session: SessionView }>(
		`/api/sessions/${encodeURIComponent(sessionId)}`
	)
	return res.session
}

export async function getSessionMessages(
	sessionId: string,
	params?: { limit?: number; before?: string }
): Promise<SessionMessagesPage> {
	const qs = new URLSearchParams()
	if (params?.limit !== undefined) {
		qs.set('limit', String(params.limit))
	}
	if (params?.before) {
		qs.set('before', params.before)
	}
	const query = qs.toString()
	return apiRequest<SessionMessagesPage>(
		`/api/sessions/${encodeURIComponent(sessionId)}/messages${query ? `?${query}` : ''}`
	)
}

export async function sendMessage(
	sessionId: string,
	input: SendMessageInput
): Promise<SendMessageResult> {
	return apiRequest<SendMessageResult>(
		`/api/sessions/${encodeURIComponent(sessionId)}/messages`,
		{
			method: 'POST',
			data: input
		}
	)
}

export async function abortSession(sessionId: string): Promise<void> {
	await apiRequest<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(sessionId)}/abort`, {
		method: 'POST'
	})
}
