import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox'
import Fastify from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelService } from '../../src/domain/models.service.ts'
import { PermissionPolicyService } from '../../src/domain/permission-policy.service.ts'
import {
	allowedPresetsForCeiling,
	clampPresetToCeiling,
	clampRuntimePermissionToCeiling,
	isPresetWithinCeiling
} from '../../src/domain/permissions.ts'
import { SessionService } from '../../src/domain/sessions.service.ts'
import type { WorkspaceService } from '../../src/domain/workspace.service.ts'
import type { RouteContext } from '../../src/http/context.ts'
import { registerErrorHandlers } from '../../src/http/errors.ts'
import { registerPermissionRoutes } from '../../src/http/routes/permissions.routes.ts'
import type { AppDb } from '../../src/store/db.ts'
import { listApprovalEvents } from '../../src/store/repositories/approvals.repo.ts'
import { createSession, findSessionById } from '../../src/store/repositories/sessions.repo.ts'
import { getSetting, upsertSetting } from '../../src/store/repositories/settings.repo.ts'
import type { SessionRow } from '../../src/store/schema.ts'
import type { WorkerManager } from '../../src/worker/manager.ts'

vi.mock('../../src/store/repositories/settings.repo.ts', () => ({
	getSetting: vi.fn(),
	upsertSetting: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../../src/store/repositories/approvals.repo.ts', () => ({
	listApprovalEvents: vi.fn(),
	tryInsertApprovalEvent: vi.fn(),
	updateApprovalOutcome: vi.fn(),
	cancelPendingApprovalsForSession: vi.fn()
}))

vi.mock('../../src/store/repositories/sessions.repo.ts', () => ({
	findSessionById: vi.fn(),
	createSession: vi.fn().mockResolvedValue(undefined),
	listSessionByWorkspace: vi.fn(),
	tryInsertMessageReceipt: vi.fn(),
	updateSessionArchive: vi.fn(),
	updateSessionBinding: vi.fn(),
	updateSessionModel: vi.fn(),
	updateSessionPermission: vi.fn().mockResolvedValue(undefined),
	updateSessionPin: vi.fn(),
	updateSessionStatus: vi.fn().mockResolvedValue(undefined),
	updateSessionTitle: vi.fn()
}))

function makeSessionRow(overrides?: Partial<SessionRow>): SessionRow {
	const now = new Date('2026-01-01T00:00:00.000Z')
	return {
		id: 'sess-1',
		user_id: 'user-1',
		workspace_id: 'ws-1',
		title: '测试会话',
		pi_session_id: null,
		session_file: null,
		status: 'idle',
		model_id: null,
		model: null,
		thinking: null,
		permission_preset: 'danger-full-access',
		sandbox_mode: 'danger-full-access',
		approval_policy: 'never',
		last_run_at: null,
		last_error: null,
		created_at: now,
		updated_at: now,
		pinned_at: null,
		archived_at: null,
		...overrides
	}
}

afterEach(() => {
	vi.clearAllMocks()
})

describe('permission ceiling helpers', () => {
	it('computes ceiling checks, allowed lists, and runtime clamps', () => {
		expect(isPresetWithinCeiling('read-only', 'workspace-write')).toBe(true)
		expect(isPresetWithinCeiling('danger-full-access', 'workspace-write')).toBe(false)
		expect(clampPresetToCeiling('danger-full-access', 'read-only')).toBe('read-only')
		expect(allowedPresetsForCeiling('workspace-write')).toEqual(['read-only', 'workspace-write'])

		expect(
			clampRuntimePermissionToCeiling(
				{ preset: 'danger-full-access', sandbox_mode: 'danger-full-access', approval_policy: 'never' },
				'workspace-write'
			)
		).toEqual({
			preset: 'workspace-write',
			sandbox_mode: 'workspace-write',
			approval_policy: 'ask'
		})
	})
})

describe('PermissionPolicyService & SessionService ceiling enforcement', () => {
	it('validates defaultPreset <= maxPreset and caches reads', async () => {
		let nowMs = 1_000
		const svc = new PermissionPolicyService({} as AppDb, { now: () => nowMs })
		vi.mocked(getSetting).mockResolvedValueOnce({
			value: { maxPreset: 'workspace-write', defaultPreset: 'workspace-write' },
			updatedAt: new Date('2026-01-01T00:00:00.000Z')
		})

		const p1 = await svc.getGlobalPolicy()
		const p2 = await svc.getGlobalPolicy()
		expect(p1).toEqual(p2)
		expect(getSetting).toHaveBeenCalledTimes(1)
		expect(p1.allowedPresets).toEqual(['read-only', 'workspace-write'])

		await expect(
			svc.updateGlobalPolicy({ maxPreset: 'read-only', defaultPreset: 'workspace-write' })
		).rejects.toMatchObject({ statusCode: 400 })

		const updated = await svc.updateGlobalPolicy({
			maxPreset: 'read-only',
			defaultPreset: 'read-only'
		})
		expect(upsertSetting).toHaveBeenCalledTimes(1)
		expect(updated.allowedPresets).toEqual(['read-only'])
	})

	it('enforces ceiling on create, updatePermission, and clamps sendMessage runtimeConfig', async () => {
		const policySvc = {
			getGlobalPolicy: vi.fn().mockResolvedValue({
				maxPreset: 'workspace-write',
				defaultPreset: 'read-only',
				allowedPresets: ['read-only', 'workspace-write'],
				updatedAt: null
			})
		} as unknown as PermissionPolicyService

		const workers = {
			getPendingApprovals: vi.fn().mockReturnValue([]),
			syncLivePermission: vi.fn().mockResolvedValue(undefined),
			notifySessionPermission: vi.fn(),
			notifySessionStatus: vi.fn(),
			notifySessionModel: vi.fn(),
			sendMessage: vi.fn().mockResolvedValue({ reqId: 'r1', sessionFile: 'f.jsonl', piSessionId: 'pi-1' })
		} as unknown as WorkerManager

		const svc = new SessionService(
			{} as AppDb,
			{ getOwned: vi.fn().mockResolvedValue({ id: 'ws-1' }) } as unknown as WorkspaceService,
			workers,
			{
				resolveForSessionCreate: vi.fn().mockResolvedValue(null),
				resolveForSessionRun: vi.fn().mockResolvedValue(null)
			} as unknown as ModelService,
			policySvc
		)

		// create 缺省使用全局 defaultPreset (read-only)
		const created = await svc.create('user-1', 'ws-1')
		expect(created.permissionPreset).toBe('read-only')
		expect(createSession).toHaveBeenCalledTimes(1)

		// create 超出上限 -> 403
		await expect(
			svc.create('user-1', 'ws-1', { permissionPreset: 'danger-full-access' })
		).rejects.toMatchObject({ statusCode: 403 })

		// updatePermission 超出上限 -> 403
		vi.mocked(findSessionById).mockResolvedValueOnce(makeSessionRow({ permission_preset: 'workspace-write', sandbox_mode: 'workspace-write', approval_policy: 'ask' }))
		await expect(
			svc.updatePermission('user-1', 'sess-1', 'danger-full-access')
		).rejects.toMatchObject({ statusCode: 403 })

		// sendMessage 存量 danger-full-access 会话被自动收敛为 workspace-write
		vi.mocked(findSessionById).mockResolvedValueOnce(makeSessionRow())
		await svc.sendMessage('user-1', 'sess-1', { text: 'hello' })
		expect(workers.sendMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				permissionConfig: {
					preset: 'workspace-write',
					sandbox_mode: 'workspace-write',
					approval_policy: 'ask'
				},
				permissionCacheKey: 'workspace-write:workspace-write:ask'
			})
		)
	})
})

describe('permission governance HTTP routes', () => {
	function makeApp(role: 'member' | 'admin') {
		const app = Fastify({ logger: false }).withTypeProvider<TypeBoxTypeProvider>()
		registerErrorHandlers(app)
		app.decorateRequest('auth', null)
		app.addHook('onRequest', async (request) => {
			request.auth = {
				userId: 'u-1',
				username: role,
				displayName: role,
				role,
				mustChangePassword: false
			}
		})
		const policySvc = new PermissionPolicyService({} as AppDb)
		const ctx = { permissionPolicyService: policySvc } as unknown as RouteContext
		return { app, ctx }
	}

	it('allows authenticated member to read policy, forbids admin endpoints (403)', async () => {
		vi.mocked(getSetting).mockResolvedValue(null)
		const { app, ctx } = makeApp('member')
		await registerPermissionRoutes(app, ctx)

		const readRes = await app.inject({ method: 'GET', url: '/api/permission-policy' })
		expect(readRes.statusCode).toBe(200)
		expect(readRes.json().data.maxPreset).toBe('danger-full-access')

		const adminGet = await app.inject({ method: 'GET', url: '/api/admin/permission-policy' })
		expect(adminGet.statusCode).toBe(403)

		const adminPut = await app.inject({
			method: 'PUT',
			url: '/api/admin/permission-policy',
			payload: { maxPreset: 'read-only', defaultPreset: 'read-only' }
		})
		expect(adminPut.statusCode).toBe(403)

		const adminAudit = await app.inject({ method: 'GET', url: '/api/admin/approval-events' })
		expect(adminAudit.statusCode).toBe(403)
		await app.close()
	})

	it('allows admin to update policy and query approval audit logs', async () => {
		vi.mocked(listApprovalEvents).mockResolvedValueOnce({
			total: 1,
			rows: [
				{
					id: '1',
					approval_id: 'ap-1',
					session_id: 'sess-1',
					session_title: '调试会话',
					user_id: 'u-2',
					username: 'bob',
					display_name: 'Bob',
					tool_name: 'bash',
					tool_call_id: 'c-1',
					requested_mode: 'workspace-write',
					args_summary_json: JSON.stringify({ command: 'touch a' }),
					reason: '需要写入',
					outcome: 'allowed-once',
					created_at: new Date('2026-01-01T00:00:00.000Z'),
					decided_at: new Date('2026-01-01T00:00:05.000Z')
				}
			]
		})

		const { app, ctx } = makeApp('admin')
		await registerPermissionRoutes(app, ctx)

		const putRes = await app.inject({
			method: 'PUT',
			url: '/api/admin/permission-policy',
			payload: { maxPreset: 'workspace-write', defaultPreset: 'workspace-write' }
		})
		expect(putRes.statusCode).toBe(200)
		expect(putRes.json().data.allowedPresets).toEqual(['read-only', 'workspace-write'])

		const auditRes = await app.inject({
			method: 'GET',
			url: '/api/admin/approval-events?outcome=allowed-once&toolName=bash&limit=10&offset=0'
		})
		expect(auditRes.statusCode).toBe(200)
		expect(auditRes.json().data).toMatchObject({
			total: 1,
			limit: 10,
			offset: 0,
			items: [
				{
					approvalId: 'ap-1',
					toolName: 'bash',
					outcome: 'allowed-once',
					argsSummary: { command: 'touch a' }
				}
			]
		})
		await app.close()
	})
})
