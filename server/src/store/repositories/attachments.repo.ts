import type { DbExecutor } from '../db.ts'
import type { NewWorkspaceAttachment, WorkspaceAttachmentRow } from '../schema.ts'

export async function createAttachment(
	db: DbExecutor,
	row: NewWorkspaceAttachment
): Promise<void> {
	await db.insertInto('workspace_attachments').values(row).execute()
}

export async function findAttachmentById(
	db: DbExecutor,
	id: string
): Promise<WorkspaceAttachmentRow | undefined> {
	return db
		.selectFrom('workspace_attachments')
		.selectAll()
		.where('id', '=', id)
		.executeTakeFirst()
}

export async function findAttachmentsByIds(
	db: DbExecutor,
	ids: readonly string[]
): Promise<WorkspaceAttachmentRow[]> {
	if (ids.length === 0) {
		return []
	}
	return db
		.selectFrom('workspace_attachments')
		.selectAll()
		.where('id', 'in', [...ids])
		.execute()
}

export async function markAttachmentsAttached(
	db: DbExecutor,
	ids: readonly string[],
	sessionId: string,
	attachedAt: Date
): Promise<void> {
	if (ids.length === 0) {
		return
	}
	await db
		.updateTable('workspace_attachments')
		.set({
			session_id: sessionId,
			attached_at: attachedAt
		})
		.where('id', 'in', [...ids])
		.where('attached_at', 'is', null)
		.execute()
}

export async function softDeleteAttachment(
	db: DbExecutor,
	id: string,
	deletedAt: Date
): Promise<void> {
	await db
		.updateTable('workspace_attachments')
		.set({ deleted_at: deletedAt })
		.where('id', '=', id)
		.execute()
}
