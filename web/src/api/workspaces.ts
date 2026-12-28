import { apiRequest } from './http.ts'
import type { ApiListData, WorkspaceView } from './types.ts'

export type CreateWorkspaceInput = {
	name: string
	description?: string
}

export async function listWorkspaces(): Promise<WorkspaceView[]> {
	const data = await apiRequest<ApiListData<WorkspaceView>>('/api/workspaces')
	return data.items
}

export function createWorkspace(input: CreateWorkspaceInput): Promise<WorkspaceView> {
	return apiRequest<WorkspaceView>('/api/workspaces', {
		method: 'POST',
		data: input
	})
}

export function getWorkspace(id: string): Promise<WorkspaceView> {
	return apiRequest<WorkspaceView>(`/api/workspaces/${encodeURIComponent(id)}`)
}
