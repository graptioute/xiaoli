import { sql } from 'kysely'
import type { DbExecutor } from '../db.ts'
import type { NewSession, SessionRow, SessionStatus } from '../schema.ts'

export type SessionArchiveFilter = 'exclude' | 'include' | 'only'

export async function listSessionByWorkspace(
	db: DbExecutor,
	workspaceId: string,
	options?: { archived?: SessionArchiveFilter }
): Promise<SessionRow[]> {
	const archivedFilter = options?.archived ?? 'exclude'
	let query = db.selectFrom('sessions')
		.selectAll()
		.where('workspace_id', '=', workspaceId)

	if (archivedFilter === 'exclude') {
		query = query.where('archived_at', 'is', null)
	} else if (archivedFilter === 'only') {
		query = query.where('archived_at', 'is not', null)
	}

	return query
		.orderBy(sql`archived_at IS NOT NULL`, 'asc')
		.orderBy(sql`pinned_at IS NULL`, 'asc')
		.orderBy('pinned_at', 'desc')
		.orderBy('updated_at', 'desc')
		.execute()
}

export async function findSessionById(db: DbExecutor, id: string): Promise<SessionRow | undefined> {
	return db.selectFrom('sessions').selectAll().where('id', '=', id).executeTakeFirst()
}

export async function createSession(db: DbExecutor, row: NewSession): Promise<void> {
	await db.insertInto('sessions').values(row).execute()
}

export async function updateSessionStatus(db: DbExecutor, id: string, status: SessionStatus, extra?: {
	lastError?: string | null,
	lastRunAt?: Date
}): Promise<void> {
	await db.updateTable('sessions')
		.set({
			status,
			...(extra?.lastError !== undefined ? { last_error: extra.lastError } : {}),
			...(extra?.lastRunAt !== undefined ? { last_run_at: extra.lastRunAt } : {}),
			updated_at: new Date()
		})
		.where('id', '=', id)
		.execute()
}

export async function updateSessionTitle(db: DbExecutor, id: string, title: string): Promise<void> {
	await db.updateTable('sessions')
		.set({ title, updated_at: new Date() })
		.where('id', '=', id)
		.execute()
}

export async function updateSessionModel(
	db: DbExecutor,
	id: string,
	patch: { modelId: string | null, model: string | null, thinking: string | null }
): Promise<void> {
	await db.updateTable('sessions')
		.set({
			model_id: patch.modelId,
			model: patch.model,
			thinking: patch.thinking,
			updated_at: new Date()
		})
		.where('id', '=', id)
		.execute()
}

export async function updateSessionPermission(
	db: DbExecutor,
	id: string,
	patch: { permissionPreset: string, sandboxMode: string, approvalPolicy: string }
): Promise<void> {
	await db.updateTable('sessions')
		.set({
			permission_preset: patch.permissionPreset,
			sandbox_mode: patch.sandboxMode,
			approval_policy: patch.approvalPolicy,
			updated_at: new Date()
		})
		.where('id', '=', id)
		.execute()
}

export async function updateSessionPin(db: DbExecutor, id: string, pinnedAt: Date | null): Promise<void> {
	await db.updateTable('sessions')
		.set({ pinned_at: pinnedAt })
		.where('id', '=', id)
		.execute()
}

export async function updateSessionArchive(db: DbExecutor, id: string, archivedAt: Date | null): Promise<void> {
	await db.updateTable('sessions')
		.set({
			archived_at: archivedAt,
			...(archivedAt !== null ? { pinned_at: null } : {})
		})
		.where('id', '=', id)
		.execute()
}

export async function updateSessionBinding(
	db: DbExecutor,
	id: string,
	binding: { sessionFile: string, piSessionId: string | null }
): Promise<void> {
	await db.updateTable('sessions')
		.set({
			session_file: binding.sessionFile,
			...(binding.piSessionId ? { pi_session_id: binding.piSessionId } : {}),
			updated_at: new Date()
		})
		.where('id', '=', id)
		.execute()
}

export async function tryInsertMessageReceipt(db: DbExecutor, input: {
	id: string,
	sessionId: string,
	clientMessageId: string,
	createAt: Date
}): Promise<boolean> {
	try {
		await db.insertInto('message_receipts')
			.values({
				id: input.id,
				session_id: input.sessionId,
				client_message_id: input.clientMessageId,
				created_at: input.createAt
			}).execute()
		return true
	} catch (err) {
		const code = (err as { code?: string, errno?: number }).code
		const errno = (err as { code?: string, errno?: number }).errno
		if (code === 'ER_DUP_ENTRY' || errno === 1062) return false
		throw err
	}
}
