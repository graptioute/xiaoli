import { Errors } from '../lib/errors.ts'
import type { PermissionPreset } from '../protocol/protocol.ts'
import type { AppDb } from '../store/db.ts'
import {
	type ApprovalAuditRow,
	listApprovalEvents
} from '../store/repositories/approvals.repo.ts'
import { getSetting, upsertSetting } from '../store/repositories/settings.repo.ts'
import type { ApprovalAuditOutcome } from '../store/schema.ts'
import {
	allowedPresetsForCeiling,
	clampPresetToCeiling,
	DEFAULT_PERMISSION_PRESET,
	isPresetWithinCeiling
} from './permissions.ts'

export const PERMISSION_POLICY_SETTING_KEY = 'permission_policy'
const POLICY_CACHE_TTL_MS = 5_000

const VALID_PRESETS: readonly PermissionPreset[] = [
	'read-only',
	'workspace-write',
	'danger-full-access'
]

type StoredPermissionPolicy = {
	maxPreset?: string
	defaultPreset?: string
}

export type GlobalPermissionPolicy = {
	maxPreset: PermissionPreset
	defaultPreset: PermissionPreset
	allowedPresets: PermissionPreset[]
	updatedAt: string | null
}

export type ApprovalAuditItem = {
	id: string
	approvalId: string
	sessionId: string
	sessionTitle: string | null
	userId: string
	username: string | null
	displayName: string | null
	toolName: string
	toolCallId: string
	requestedMode: string | null
	argsSummary: unknown
	reason: string | null
	outcome: ApprovalAuditOutcome
	createdAt: string
	decidedAt: string | null
}

export type ApprovalAuditPage = {
	items: ApprovalAuditItem[]
	total: number
	limit: number
	offset: number
}

function normalizePreset(raw: unknown, fallback: PermissionPreset): PermissionPreset {
	return typeof raw === 'string' && VALID_PRESETS.includes(raw as PermissionPreset)
		? (raw as PermissionPreset)
		: fallback
}

function parseJsonSummary(raw: unknown): unknown {
	if (raw === null || raw === undefined) {
		return null
	}
	if (typeof raw === 'string') {
		try {
			return JSON.parse(raw)
		} catch {
			return raw
		}
	}
	return raw
}

function toAuditItem(row: ApprovalAuditRow): ApprovalAuditItem {
	return {
		id: row.id,
		approvalId: row.approval_id,
		sessionId: row.session_id,
		sessionTitle: row.session_title,
		userId: row.user_id,
		username: row.username,
		displayName: row.display_name,
		toolName: row.tool_name,
		toolCallId: row.tool_call_id,
		requestedMode: row.requested_mode,
		argsSummary: parseJsonSummary(row.args_summary_json),
		reason: row.reason,
		outcome: row.outcome,
		createdAt: row.created_at.toISOString(),
		decidedAt: row.decided_at ? row.decided_at.toISOString() : null
	}
}

export function buildDefaultGlobalPermissionPolicy(): GlobalPermissionPolicy {
	return {
		maxPreset: 'danger-full-access',
		defaultPreset: DEFAULT_PERMISSION_PRESET,
		allowedPresets: allowedPresetsForCeiling('danger-full-access'),
		updatedAt: null
	}
}

/**
 * 全局权限治理与审批审计服务。
 * - 管理全局最高权限上限 `maxPreset` 与新会话默认预设 `defaultPreset`
 * - 使用 5 秒短 TTL 内存缓存降低 `sendMessage` 热路径的 DB 查询开销
 */
export class PermissionPolicyService {
	private readonly db: AppDb
	private readonly now: () => number
	private cache: { value: GlobalPermissionPolicy; expiresAt: number } | null = null

	constructor(db: AppDb, options?: { now?: () => number }) {
		this.db = db
		this.now = options?.now ?? Date.now
	}

	invalidateCache(): void {
		this.cache = null
	}

	async getGlobalPolicy(): Promise<GlobalPermissionPolicy> {
		const currentMs = this.now()
		if (this.cache && this.cache.expiresAt > currentMs) {
			return this.cache.value
		}

		const stored = await getSetting<StoredPermissionPolicy>(this.db, PERMISSION_POLICY_SETTING_KEY)
		let policy: GlobalPermissionPolicy
		if (!stored) {
			policy = buildDefaultGlobalPermissionPolicy()
		} else {
			const maxPreset = normalizePreset(stored.value.maxPreset, 'danger-full-access')
			const rawDefault = normalizePreset(stored.value.defaultPreset, DEFAULT_PERMISSION_PRESET)
			const defaultPreset = clampPresetToCeiling(rawDefault, maxPreset)
			policy = {
				maxPreset,
				defaultPreset,
				allowedPresets: allowedPresetsForCeiling(maxPreset),
				updatedAt: stored.updatedAt.toISOString()
			}
		}

		this.cache = { value: policy, expiresAt: currentMs + POLICY_CACHE_TTL_MS }
		return policy
	}

	async updateGlobalPolicy(input: {
		maxPreset: PermissionPreset
		defaultPreset: PermissionPreset
	}): Promise<GlobalPermissionPolicy> {
		if (!isPresetWithinCeiling(input.defaultPreset, input.maxPreset)) {
			throw Errors.badRequest('默认权限模式不能高于全局最高权限上限')
		}

		const nowDate = new Date(this.now())
		await upsertSetting(
			this.db,
			PERMISSION_POLICY_SETTING_KEY,
			{
				maxPreset: input.maxPreset,
				defaultPreset: input.defaultPreset
			},
			nowDate
		)

		const next: GlobalPermissionPolicy = {
			maxPreset: input.maxPreset,
			defaultPreset: input.defaultPreset,
			allowedPresets: allowedPresetsForCeiling(input.maxPreset),
			updatedAt: nowDate.toISOString()
		}
		this.cache = { value: next, expiresAt: this.now() + POLICY_CACHE_TTL_MS }
		return next
	}

	async listApprovalAuditEvents(query: {
		userId?: string
		sessionId?: string
		outcome?: ApprovalAuditOutcome
		toolName?: string
		limit?: number
		offset?: number
	}): Promise<ApprovalAuditPage> {
		const limit = Math.min(Math.max(query.limit ?? 20, 1), 100)
		const offset = Math.max(query.offset ?? 0, 0)
		const { rows, total } = await listApprovalEvents(this.db, {
			userId: query.userId?.trim() || undefined,
			sessionId: query.sessionId?.trim() || undefined,
			outcome: query.outcome,
			toolName: query.toolName?.trim() || undefined,
			limit,
			offset
		})
		return {
			items: rows.map(toAuditItem),
			total,
			limit,
			offset
		}
	}
}
