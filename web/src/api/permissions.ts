import { apiRequest } from './http.ts'
import type {
	ApprovalAuditOutcome,
	ApprovalAuditPage,
	GlobalPermissionPolicy,
	PermissionPreset
} from './types.ts'

export type ListAdminApprovalEventsParams = {
	userId?: string
	sessionId?: string
	outcome?: ApprovalAuditOutcome
	toolName?: string
	limit?: number
	offset?: number
}

export function getPermissionPolicy(): Promise<GlobalPermissionPolicy> {
	return apiRequest<GlobalPermissionPolicy>('/api/permission-policy')
}

export function updateAdminPermissionPolicy(input: {
	maxPreset: PermissionPreset
	defaultPreset: PermissionPreset
}): Promise<GlobalPermissionPolicy> {
	return apiRequest<GlobalPermissionPolicy>('/api/admin/permission-policy', {
		method: 'PUT',
		data: input
	})
}

export function listAdminApprovalEvents(
	params?: ListAdminApprovalEventsParams
): Promise<ApprovalAuditPage> {
	const qs = new URLSearchParams()
	if (params?.userId) qs.set('userId', params.userId)
	if (params?.sessionId) qs.set('sessionId', params.sessionId)
	if (params?.outcome) qs.set('outcome', params.outcome)
	if (params?.toolName) qs.set('toolName', params.toolName)
	if (params?.limit !== undefined) qs.set('limit', String(params.limit))
	if (params?.offset !== undefined) qs.set('offset', String(params.offset))
	const query = qs.toString()
	return apiRequest<ApprovalAuditPage>(`/api/admin/approval-events${query ? `?${query}` : ''}`)
}
