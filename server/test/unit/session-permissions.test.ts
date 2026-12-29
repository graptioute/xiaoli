import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox'
import Fastify, { type FastifyBaseLogger } from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	deriveEffectivePermissionPreset,
	extractSessionPermission,
	mapApprovalDecision,
	resolvePermissionPreset
} from '../../src/domain/permissions.ts'
import { SessionService } from '../../src/domain/sessions.service.ts'
import type { WorkspaceService } from '../../src/domain/workspace.service.ts'
import type { RouteContext } from '../../src/http/context.ts'
import { registerErrorHandlers } from '../../src/http/errors.ts'
import { registerSessionRoutes } from '../../src/http/routes/sessions.routes.ts'
import type { AppDb } from '../../src/store/db.ts'
import {
	cancelPendingApprovalsForSession,
	tryInsertApprovalEvent,
	updateApprovalOutcome
} from '../../src/store/repositories/approvals.repo.ts'
import {
	findSessionById,
	updateSessionPermission,
	updateSessionStatus
} from '../../src/store/repositories/sessions.repo.ts'
import type { SessionRow } from '../../src/store/schema.ts'
import { type SessionRuntime, UpstreamFrameHandler } from '../../src/worker/frame-handler.ts'
import type { WorkerManager } from '../../src/worker/manager.ts'
import { SessionEventRing } from '../../src/worker/sse/ring.ts'
import { SseHub } from '../../src/worker/sse/sse-hub.ts'

vi.mock('../../src/store/repositories/sessions.repo.ts', () => ({
	findSessionById: vi.fn(),
	updateSessionPermission: vi.fn().mockResolvedValue(undefined),
	updateSessionStatus: vi.fn().mockResolvedValue(undefined),
	createSession: vi.fn(),
	listSessionByWorkspace: vi.fn(),
	tryInsertMessageReceipt: vi.fn(),
	updateSessionArchive: vi.fn(),
	updateSessionBinding: vi.fn(),
	updateSessionModel: vi.fn(),
	updateSessionPin: vi.fn(),
	updateSessionTitle: vi.fn()
}))

vi.mock('../../src/store/repositories/approvals.repo.ts', () => ({
	tryInsertApprovalEvent: vi.fn().mockResolvedValue(true),
	updateApprovalOutcome: vi.fn().mockResolvedValue(undefined),
	cancelPendingApprovalsForSession: vi.fn().mockResolvedValue(undefined)
}))

const noopLog = {
	info: () => undefined,
	warn: () => undefined,
	error: () => undefined,
	debug: () => undefined,
	fatal: () => undefined,
	trace: () => undefined,
	child: () => noopLog
} as unknown as FastifyBaseLogger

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
		model_id: 'model-1',
		model: 'deepseek-chat',
		thinking: 'medium',
		permission_preset: 'workspace-write',
		sandbox_mode: 'workspace-write',
		approval_policy: 'ask',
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

describe('permissions domain helpers', () => {
	it('expands presets and derives effective preset including custom fallback', () => {
		expect(resolvePermissionPreset('read-only')).toEqual({
			preset: 'read-only',
			sandbox_mode: 'read-only',
			approval_policy: 'ask'
		})
		expect(resolvePermissionPreset('danger-full-access')).toEqual({
			preset: 'danger-full-access',
			sandbox_mode: 'danger-full-access',
			approval_policy: 'never'
		})
		expect(deriveEffectivePermissionPreset('read-only', 'read-only', 'ask')).toBe('read-only')
		expect(deriveEffectivePermissionPreset('read-only', 'workspace-write', 'ask')).toBe(
			'workspace-write'
		)
		expect(deriveEffectivePermissionPreset('read-only', 'read-only', 'never')).toBe('custom')
		expect(mapApprovalDecision('allow_once')).toBe('allowed-once')
		expect(mapApprovalDecision('reject')).toBe('rejected')

		const extracted = extractSessionPermission({
			permission_preset: 'workspace-write',
			sandbox_mode: 'workspace-write',
			approval_policy: 'ask'
		})
		expect(extracted.cacheKey).toBe('workspace-write:workspace-write:ask')
	})
})

describe('UpstreamFrameHandler approval lifecycle', () => {
	function createHarness() {
		const runtimes = new Map<string, SessionRuntime>()
		const sse = new SseHub()
		const publishUserSpy = vi.spyOn(sse, 'publishUser')
		const getRuntime = (sessionId: string): SessionRuntime => {
			let rt = runtimes.get(sessionId)
			if (!rt) {
				rt = {
					ownerUserId: 'user-1',
					ring: new SessionEventRing(),
					appliedModel: null,
					appliedPermission: null,
					pendingApprovals: new Map()
				}
				runtimes.set(sessionId, rt)
			}
			return rt
		}
		const handler = new UpstreamFrameHandler({
			db: {} as AppDb,
			sse,
			log: noopLog,
			getRuntime
		})
		return { handler, sse, getRuntime, publishUserSpy }
	}

	it('tracks approval_requested and approval_resolved and writes audit events', () => {
		const h = createHarness()
		h.handler.handleFrame({
			type: 'event',
			session_id: 's-1',
			epoch: 'e-1',
			seq: 1,
			kind: 'approval_requested',
			payload: {
				approval_id: 'ap-1',
				call_id: 'call-1',
				tool_name: 'write',
				args_summary: { path: '../outside.txt' },
				target_mode: 'danger-full-access',
				reason: '越界写',
				created_at: '2026-01-01T00:00:00.000Z',
				expires_at: '2026-01-01T00:10:00.000Z'
			}
		})

		expect(h.getRuntime('s-1').pendingApprovals.size).toBe(1)
		expect(tryInsertApprovalEvent).toHaveBeenCalledTimes(1)
		expect(h.publishUserSpy).toHaveBeenCalledWith(
			'user-1',
			'session_approval',
			expect.objectContaining({ sessionId: 's-1', pendingCount: 1 })
		)

		h.handler.handleFrame({
			type: 'event',
			session_id: 's-1',
			epoch: 'e-1',
			seq: 2,
			kind: 'approval_resolved',
			payload: {
				approval_id: 'ap-1',
				call_id: 'call-1',
				outcome: 'allowed-once'
			}
		})

		expect(h.getRuntime('s-1').pendingApprovals.size).toBe(0)
		expect(updateApprovalOutcome).toHaveBeenCalledWith(
			expect.anything(),
			'ap-1',
			'allowed-once',
			expect.any(Date)
		)
		expect(h.publishUserSpy).toHaveBeenLastCalledWith(
			'user-1',
			'session_approval',
			expect.objectContaining({ sessionId: 's-1', pendingCount: 0 })
		)
		h.sse.close()
	})

	it('restores pending approvals from session_snapshot and clears them on worker_exited / offline', () => {
		const h = createHarness()
		h.handler.handleFrame({
			type: 'session_snapshot',
			session_id: 's-1',
			epoch: 'e-1',
			latest_seq: 5,
			summary: {
				session_id: 's-1',
				user_id: 'user-1',
				epoch: 'e-1',
				pid: 100,
				state: 'running',
				started_at: '2026-01-01T00:00:00.000Z',
				last_seen_at: '2026-01-01T00:00:00.000Z',
				pending_approvals: [
					{
						approval_id: 'ap-snap',
						call_id: 'call-snap',
						tool_name: 'bash',
						args_summary: { command: 'ls' },
						reason: '只读确认',
						created_at: '2026-01-01T00:00:00.000Z',
						expires_at: '2026-01-01T00:10:00.000Z'
					}
				]
			}
		})
		expect(h.getRuntime('s-1').pendingApprovals.size).toBe(1)

		h.handler.handleFrame({
			type: 'worker_exited',
			session_id: 's-1',
			epoch: 'e-1',
			pid: 100,
			exit_code: 1,
			signal: null
		})
		expect(h.getRuntime('s-1').pendingApprovals.size).toBe(0)
		expect(cancelPendingApprovalsForSession).toHaveBeenCalledTimes(1)
		expect(updateSessionStatus).toHaveBeenCalled()

		h.getRuntime('s-2').pendingApprovals.set('ap-2', {
			approvalId: 'ap-2',
			callId: 'c-2',
			toolName: 'edit',
			argsSummary: { path: 'a.txt' },
			reason: 'offline test',
			createdAt: '2026-01-01T00:00:00.000Z',
			expiresAt: '2026-01-01T00:10:00.000Z'
		})
		h.handler.handleAgentOffline(['s-2'])
		expect(h.getRuntime('s-2').pendingApprovals.size).toBe(0)
		expect(cancelPendingApprovalsForSession).toHaveBeenCalledTimes(2)
		h.sse.close()
	})
})

describe('permission and approval HTTP routes', () => {
	function makeApp(workers: Partial<WorkerManager>) {
		const app = Fastify({ logger: false }).withTypeProvider<TypeBoxTypeProvider>()
		registerErrorHandlers(app)
		app.decorateRequest('auth', null)
		app.addHook('onRequest', async (request) => {
			request.auth = {
				userId: 'user-1',
				username: 'alice',
				displayName: 'Alice',
				role: 'member',
				mustChangePassword: false
			}
		})
		const service = new SessionService(
			{} as AppDb,
			{} as WorkspaceService,
			workers as WorkerManager,
			{} as never
		)
		const ctx = {
			sessionsService: service,
			workerManager: workers as WorkerManager
		} as unknown as RouteContext
		return { app, ctx }
	}

	it('switches permission when idle and rejects when running (409)', async () => {
		const syncLivePermission = vi.fn().mockResolvedValue(undefined)
		const notifySessionPermission = vi.fn()
		const getPendingApprovals = vi.fn().mockReturnValue([])
		const { app, ctx } = makeApp({
			syncLivePermission,
			notifySessionPermission,
			getPendingApprovals
		})
		await registerSessionRoutes(app, ctx)

		vi.mocked(findSessionById).mockResolvedValueOnce(makeSessionRow({ status: 'idle' }))
		const okRes = await app.inject({
			method: 'PATCH',
			url: '/api/sessions/sess-1/permission',
			payload: { preset: 'read-only' }
		})
		expect(okRes.statusCode).toBe(200)
		expect(syncLivePermission).toHaveBeenCalledWith(
			'sess-1',
			{ preset: 'read-only', sandbox_mode: 'read-only', approval_policy: 'ask' },
			'read-only:read-only:ask'
		)
		expect(updateSessionPermission).toHaveBeenCalled()
		expect(notifySessionPermission).toHaveBeenCalled()

		vi.mocked(findSessionById).mockResolvedValueOnce(makeSessionRow({ status: 'running' }))
		const conflictRes = await app.inject({
			method: 'PATCH',
			url: '/api/sessions/sess-1/permission',
			payload: { preset: 'danger-full-access' }
		})
		expect(conflictRes.statusCode).toBe(409)
		await app.close()
	})

	it('responds to pending approval and returns 409 for missing/expired approval', async () => {
		const respondApproval = vi.fn().mockResolvedValue(undefined)
		const getPendingApprovals = vi
			.fn()
			.mockReturnValueOnce([
				{
					approvalId: 'ap-1',
					callId: 'call-1',
					toolName: 'write',
					argsSummary: { path: '../x' },
					reason: '越界',
					createdAt: '2026-01-01T00:00:00.000Z',
					expiresAt: '2026-01-01T00:10:00.000Z'
				}
			])
			.mockReturnValueOnce([])

		const { app, ctx } = makeApp({ respondApproval, getPendingApprovals })
		await registerSessionRoutes(app, ctx)

		vi.mocked(findSessionById).mockResolvedValue(makeSessionRow({ status: 'running' }))

		const okRes = await app.inject({
			method: 'POST',
			url: '/api/sessions/sess-1/approvals/ap-1',
			payload: { decision: 'allow_once' }
		})
		expect(okRes.statusCode).toBe(202)
		expect(respondApproval).toHaveBeenCalledWith('sess-1', 'ap-1', 'allowed-once')

		const goneRes = await app.inject({
			method: 'POST',
			url: '/api/sessions/sess-1/approvals/ap-missing',
			payload: { decision: 'reject' }
		})
		expect(goneRes.statusCode).toBe(409)
		await app.close()
	})
})
