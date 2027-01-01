import { Errors } from '../lib/errors.ts'
import { newId } from '../lib/id.ts'
import type { MessageAttachment } from '../protocol/protocol.ts'
import type { AppDb } from '../store/db.ts'
import {
	createAttachment,
	findAttachmentById,
	findAttachmentsByIds,
	markAttachmentsAttached,
	softDeleteAttachment
} from '../store/repositories/attachments.repo.ts'
import type { WorkspaceAttachmentRow } from '../store/schema.ts'
import type { AgentClient } from '../worker/transport/client.ts'
import type { WorkspaceService } from './workspace.service.ts'

export type AttachmentsLimits = {
	maxAttachmentsPerMessage: number
	maxImagesPerMessage: number
}

function toMessageAttachment(row: WorkspaceAttachmentRow): MessageAttachment {
	return {
		id: row.id,
		name: row.original_name,
		path: row.storage_path,
		mime: row.mime_type,
		size: Number(row.size_bytes),
		kind: row.kind
	}
}

export class AttachmentsService {
	private readonly db: AppDb
	private readonly workspaces: WorkspaceService
	private readonly agentClient: AgentClient
	private readonly limits: AttachmentsLimits

	constructor(
		db: AppDb,
		workspaces: WorkspaceService,
		agentClient: AgentClient,
		limits: AttachmentsLimits = { maxAttachmentsPerMessage: 10, maxImagesPerMessage: 5 }
	) {
		this.db = db
		this.workspaces = workspaces
		this.agentClient = agentClient
		this.limits = limits
	}

	async upload(
		actorUserId: string,
		workspaceId: string,
		input: { fileName: string; stream: NodeJS.ReadableStream }
	): Promise<MessageAttachment> {
		const workspace = await this.workspaces.getOwned(actorUserId, workspaceId)
		const attachmentId = newId()

		const uploaded = await this.agentClient.uploadWorkspaceFile({
			userId: workspace.user_id,
			workspaceId: workspace.id,
			attachmentId,
			fileName: input.fileName,
			stream: input.stream
		})

		try {
			await createAttachment(this.db, {
				id: attachmentId,
				user_id: workspace.user_id,
				workspace_id: workspace.id,
				session_id: null,
				original_name: uploaded.name,
				storage_path: uploaded.path,
				mime_type: uploaded.mime,
				kind: uploaded.kind,
				size_bytes: uploaded.size,
				sha256: uploaded.sha256,
				created_at: new Date(),
				attached_at: null,
				deleted_at: null
			})
		} catch (error) {
			// DB 写入失败时尝试回收磁盘文件，避免产生无主孤儿
			await this.agentClient
				.deleteWorkspaceUpload({
					userId: workspace.user_id,
					workspaceId: workspace.id,
					attachmentId
				})
				.catch(() => undefined)
			throw error
		}

		return {
			id: attachmentId,
			name: uploaded.name,
			path: uploaded.path,
			mime: uploaded.mime,
			size: uploaded.size,
			kind: uploaded.kind
		}
	}

	async deleteDraft(
		actorUserId: string,
		workspaceId: string,
		attachmentId: string
	): Promise<void> {
		const workspace = await this.workspaces.getOwned(actorUserId, workspaceId)
		const row = await findAttachmentById(this.db, attachmentId)
		if (!row || row.deleted_at !== null || row.workspace_id !== workspace.id) {
			throw Errors.notFound('附件不存在')
		}
		if (row.user_id !== actorUserId) {
			throw Errors.forbidden('无权删除该附件')
		}
		if (row.attached_at !== null) {
			throw Errors.conflict('已随消息发送的附件不能删除')
		}

		await this.agentClient.deleteWorkspaceUpload({
			userId: workspace.user_id,
			workspaceId: workspace.id,
			attachmentId: row.id
		})
		await softDeleteAttachment(this.db, row.id, new Date())
	}

	async resolveForMessage(
		actorUserId: string,
		workspaceId: string,
		rawAttachmentIds: readonly string[]
	): Promise<MessageAttachment[]> {
		const uniqueIds: string[] = []
		const seen = new Set<string>()
		for (const rawId of rawAttachmentIds) {
			const id = rawId.trim()
			if (!id || seen.has(id)) continue
			seen.add(id)
			uniqueIds.push(id)
		}
		if (uniqueIds.length === 0) {
			return []
		}
		if (uniqueIds.length > this.limits.maxAttachmentsPerMessage) {
			throw Errors.badRequest(`单条消息最多附带 ${this.limits.maxAttachmentsPerMessage} 个附件`)
		}

		const rows = await findAttachmentsByIds(this.db, uniqueIds)
		const byId = new Map<string, WorkspaceAttachmentRow>()
		for (const row of rows) {
			byId.set(row.id, row)
		}

		const resolved: MessageAttachment[] = []
		let imageCount = 0
		for (const id of uniqueIds) {
			const row = byId.get(id)
			if (
				!row ||
				row.deleted_at !== null ||
				row.user_id !== actorUserId ||
				row.workspace_id !== workspaceId
			) {
				throw Errors.badRequest('包含无效或已删除的附件')
			}
			if (row.kind === 'image') {
				imageCount += 1
			}
			resolved.push(toMessageAttachment(row))
		}

		if (imageCount > this.limits.maxImagesPerMessage) {
			throw Errors.badRequest(`单条消息最多附带 ${this.limits.maxImagesPerMessage} 张图片`)
		}

		return resolved
	}

	async markAttached(ids: readonly string[], sessionId: string): Promise<void> {
		if (ids.length === 0) {
			return
		}
		await markAttachmentsAttached(this.db, ids, sessionId, new Date())
	}
}
