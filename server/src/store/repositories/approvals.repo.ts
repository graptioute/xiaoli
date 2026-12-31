import type { DbExecutor } from '../db.ts'
import type { ApprovalAuditOutcome, NewApprovalEvent } from '../schema.ts'

export async function tryInsertApprovalEvent(
	db: DbExecutor,
	row: NewApprovalEvent
): Promise<boolean> {
	try {
		await db.insertInto('approval_events').values(row).execute()
		return true
	} catch (err) {
		const code = (err as { code?: string; errno?: number }).code
		const errno = (err as { code?: string; errno?: number }).errno
		if (code === 'ER_DUP_ENTRY' || errno === 1062) return false
		throw err
	}
}

export async function updateApprovalOutcome(
	db: DbExecutor,
	approvalId: string,
	outcome: Exclude<ApprovalAuditOutcome, 'pending'>,
	decidedAt: Date
): Promise<void> {
	await db
		.updateTable('approval_events')
		.set({ outcome, decided_at: decidedAt })
		.where('approval_id', '=', approvalId)
		.where('outcome', '=', 'pending')
		.execute()
}

export async function cancelPendingApprovalsForSession(
	db: DbExecutor,
	sessionId: string,
	decidedAt: Date
): Promise<void> {
	await db
		.updateTable('approval_events')
		.set({ outcome: 'cancelled', decided_at: decidedAt })
		.where('session_id', '=', sessionId)
		.where('outcome', '=', 'pending')
		.execute()
}
