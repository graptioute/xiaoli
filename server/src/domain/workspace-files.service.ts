import { Errors } from '../lib/errors.ts'
import type { WorkspaceDirListing, WorkspaceFileContent } from '../protocol/protocol.ts'
import type { AgentClient } from '../worker/transport/client.ts'
import type { WorkspaceService } from './workspace.service.ts'

export class WorkspaceFilesService {
	private readonly workspaces: WorkspaceService
	private readonly agentClient: AgentClient

	constructor(workspaces: WorkspaceService, agentClient: AgentClient) {
		this.workspaces = workspaces
		this.agentClient = agentClient
	}

	async listDir(
		actorUserId: string,
		workspaceId: string,
		input: { path?: string; includeHidden?: boolean }
	): Promise<WorkspaceDirListing> {
		const workspace = await this.workspaces.getOwned(actorUserId, workspaceId)
		return this.agentClient.listWorkspaceFiles({
			userId: workspace.user_id,
			workspaceId: workspace.id,
			path: input.path,
			includeHidden: input.includeHidden
		})
	}

	async readContent(
		actorUserId: string,
		workspaceId: string,
		path: string
	): Promise<WorkspaceFileContent> {
		const trimmed = path.trim()
		if (!trimmed) {
			throw Errors.badRequest('path is required')
		}
		const workspace = await this.workspaces.getOwned(actorUserId, workspaceId)
		return this.agentClient.getWorkspaceFileContent({
			userId: workspace.user_id,
			workspaceId: workspace.id,
			path: trimmed
		})
	}

	async openRaw(
		actorUserId: string,
		workspaceId: string,
		input: { path: string; download?: boolean }
	): Promise<Response> {
		const trimmed = input.path.trim()
		if (!trimmed) {
			throw Errors.badRequest('path is required')
		}
		const workspace = await this.workspaces.getOwned(actorUserId, workspaceId)
		return this.agentClient.fetchWorkspaceFileRaw({
			userId: workspace.user_id,
			workspaceId: workspace.id,
			path: trimmed,
			download: input.download
		})
	}
}
