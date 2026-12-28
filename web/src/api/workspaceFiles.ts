import { apiRequest } from './http.ts'
import type { WorkspaceDirListing, WorkspaceFileContent } from './types.ts'

export function listWorkspaceFiles(
	workspaceId: string,
	path = '',
	options: { includeHidden?: boolean } = {}
): Promise<WorkspaceDirListing> {
	const qs = new URLSearchParams()
	if (path) {
		qs.set('path', path)
	}
	if (options.includeHidden) {
		qs.set('hidden', '1')
	}
	const suffix = qs.toString()
	const url = `/api/workspaces/${encodeURIComponent(workspaceId)}/files${suffix ? `?${suffix}` : ''}`
	return apiRequest<WorkspaceDirListing>(url)
}

export function getWorkspaceFileContent(
	workspaceId: string,
	path: string
): Promise<WorkspaceFileContent> {
	const qs = new URLSearchParams({ path })
	return apiRequest<WorkspaceFileContent>(
		`/api/workspaces/${encodeURIComponent(workspaceId)}/files/content?${qs.toString()}`
	)
}

export function buildWorkspaceFileRawUrl(
	workspaceId: string,
	path: string,
	options: { download?: boolean } = {}
): string {
	const qs = new URLSearchParams({ path })
	if (options.download) {
		qs.set('download', '1')
	}
	return `/api/workspaces/${encodeURIComponent(workspaceId)}/files/raw?${qs.toString()}`
}
