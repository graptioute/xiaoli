import { apiRequest } from './http.ts'
import type {
	ApiListData,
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
	const data = await apiRequest<ApiListData<SessionView>>(
		`/api/workspaces/${encodeURIComponent(workspaceId)}/sessions${query}`
	)
	return data.items
}

export function updateSession(
	sessionId: string,
	input: UpdateSessionInput
): Promise<SessionView> {
	return apiRequest<SessionView>(`/api/sessions/${encodeURIComponent(sessionId)}`, {
		method: 'PATCH',
		data: input
	})
}

export function createSession(
	workspaceId: string,
	input?: CreateSessionInput
): Promise<SessionView> {
	const data: CreateSessionInput = {}
	if (input?.title) data.title = input.title
	if (input?.modelId) data.modelId = input.modelId
	if (input?.thinking !== undefined) data.thinking = input.thinking
	return apiRequest<SessionView>(
		`/api/workspaces/${encodeURIComponent(workspaceId)}/sessions`,
		{
			method: 'POST',
			data
		}
	)
}

export function updateSessionModel(
	sessionId: string,
	input: UpdateSessionModelInput
): Promise<SessionView> {
	return apiRequest<SessionView>(`/api/sessions/${encodeURIComponent(sessionId)}/model`, {
		method: 'PATCH',
		data: input
	})
}

export function getSession(sessionId: string): Promise<SessionView> {
	return apiRequest<SessionView>(`/api/sessions/${encodeURIComponent(sessionId)}`)
}

export function getSessionMessages(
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

export function sendMessage(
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
	await apiRequest<null>(`/api/sessions/${encodeURIComponent(sessionId)}/abort`, {
		method: 'POST'
	})
}
