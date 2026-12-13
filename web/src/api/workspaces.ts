import { apiRequest } from './http.ts'
import type { WorkspaceView } from './types.ts'

export type CreateWorkspaceInput = {
  name: string
  description?: string
  defaultModel?: string
  defaultThinking?: string
}

export async function listWorkspaces(): Promise<WorkspaceView[]> {
  const res = await apiRequest<{ workspaces: WorkspaceView[] }>('/api/workspaces')
  return res.workspaces
}

export async function createWorkspace(input: CreateWorkspaceInput): Promise<WorkspaceView> {
  const res = await apiRequest<{ workspace: WorkspaceView }>('/api/workspaces', {
    method: 'POST',
    data: input,
  })
  return res.workspace
}

export async function getWorkspace(id: string): Promise<WorkspaceView> {
  const res = await apiRequest<{ workspace: WorkspaceView }>(
    `/api/workspaces/${encodeURIComponent(id)}`,
  )
  return res.workspace
}
