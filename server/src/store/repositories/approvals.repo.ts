import { sql } from 'kysely'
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

export type ListApprovalEventsFilter = {
	userId?: string
	sessionId?: string
	outcome?: ApprovalAuditOutcome
	toolName?: string
	limit: number
	offset: number
}

export type ApprovalAuditRow = {
	id: string
	approval_id: string
	session_id: string
	session_title: string | null
	user_id: string
	username: string | null
	display_name: string | null
	tool_name: string
	tool_call_id: string
	requested_mode: string | null
	args_summary_json: unknown
	reason: string | null
	outcome: ApprovalAuditOutcome
	created_at: Date
	decided_at: Date | null
}

export async function listApprovalEvents(
	db: DbExecutor,
	filter: ListApprovalEventsFilter
): Promise<{ rows: ApprovalAuditRow[]; total: number }> {
	let baseQuery = db
		.selectFrom('approval_events as a')
		.leftJoin('users as u', 'u.id', 'a.user_id')
		.leftJoin('sessions as s', 's.id', 'a.session_id')

	if (filter.userId) {
		baseQuery = baseQuery.where('a.user_id', '=', filter.userId)
	}
	if (filter.sessionId) {
		baseQuery = baseQuery.where('a.session_id', '=', filter.sessionId)
	}
	if (filter.outcome) {
		baseQuery = baseQuery.where('a.outcome', '=', filter.outcome)
	}
	if (filter.toolName) {
		baseQuery = baseQuery.where('a.tool_name', '=', filter.toolName)
	}

	const countRow = await baseQuery
		.select(sql<number>`COUNT(*)`.as('total'))
		.executeTakeFirst()
	const total = Number(countRow?.total ?? 0)

	const rows = await baseQuery
		.select([
			'a.id',
			'a.approval_id',
			'a.session_id',
			's.title as session_title',
			'a.user_id',
			'u.username',
			'u.display_name',
			'a.tool_name',
			'a.tool_call_id',
			'a.requested_mode',
			'a.args_summary_json',
			'a.reason',
			'a.outcome',
			'a.created_at',
			'a.decided_at'
		])
		.orderBy('a.created_at', 'desc')
		.orderBy('a.id', 'desc')
		.limit(filter.limit)
		.offset(filter.offset)
		.execute()

	return { rows, total }
}
