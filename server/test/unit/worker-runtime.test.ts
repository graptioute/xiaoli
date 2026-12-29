import type { FastifyBaseLogger } from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusResponse, SessionSummary } from '../../src/protocol/protocol.ts'
import type { AppDb } from '../../src/store/db.ts'
import { updateSessionStatus } from '../../src/store/repositories/sessions.repo.ts'
import { type SessionRuntime, UpstreamFrameHandler } from '../../src/worker/frame-handler.ts'
import { SessionEventRing } from '../../src/worker/sse/ring.ts'
import { SseHub } from '../../src/worker/sse/sse-hub.ts'
import { AgentHealthMonitor } from '../../src/worker/transport/health-monitor.ts'

vi.mock('../../src/store/repositories/sessions.repo.ts', () => ({
	updateSessionStatus: vi.fn().mockResolvedValue(undefined)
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

function makeSummary(overrides?: Partial<SessionSummary>): SessionSummary {
	return {
		session_id: 's-1',
		user_id: 'u-1',
		epoch: 'e-1',
		pid: 123,
		state: 'running',
		started_at: '2026-01-01T00:00:00.000Z',
		last_seen_at: '2026-01-01T00:00:00.000Z',
		...overrides
	}
}

function makeStatusResponse(sessions: SessionSummary[]): AgentStatusResponse {
	return {
		at: '2026-01-01T00:00:00.000Z',
		load: {
			sessions: sessions.length,
			max_sessions: 10,
			load1: 0.1,
			free_bytes: 1024
		},
		sessions
	}
}

afterEach(() => {
	vi.clearAllMocks()
})

describe('AgentHealthMonitor', () => {
	it('discovers sessions on healthy poll', async () => {
		const summary = makeSummary()
		const onSessionsDiscovered = vi.fn()
		const onAgentOffline = vi.fn()
		const monitor = new AgentHealthMonitor({
			client: {
				getStatus: vi.fn().mockResolvedValue(makeStatusResponse([summary]))
			},
			log: noopLog,
			offlineThresholdMs: 30_000,
			onSessionsDiscovered,
			onAgentOffline,
			now: () => 1_000
		})

		await monitor.pollOnce()

		expect(onSessionsDiscovered).toHaveBeenCalledWith([summary])
		expect(onAgentOffline).not.toHaveBeenCalled()
	})

	it('triggers onAgentOffline once after threshold and resets after recovery', async () => {
		let nowMs = 1_000
		const getStatus = vi.fn<() => Promise<AgentStatusResponse>>()
		const onSessionsDiscovered = vi.fn()
		const onAgentOffline = vi.fn()
		const monitor = new AgentHealthMonitor({
			client: { getStatus },
			log: noopLog,
			offlineThresholdMs: 30_000,
			onSessionsDiscovered,
			onAgentOffline,
			now: () => nowMs
		})

		// Healthy baseline
		getStatus.mockResolvedValueOnce(makeStatusResponse([]))
		await monitor.pollOnce()

		// Fail before threshold
		nowMs = 20_000
		getStatus.mockRejectedValueOnce(new Error('connect failed'))
		await monitor.pollOnce()
		expect(onAgentOffline).not.toHaveBeenCalled()

		// Fail at threshold -> fires once
		nowMs = 31_000
		getStatus.mockRejectedValueOnce(new Error('connect failed'))
		await monitor.pollOnce()
		expect(onAgentOffline).toHaveBeenCalledTimes(1)

		// Still failing -> does not fire again
		nowMs = 45_000
		getStatus.mockRejectedValueOnce(new Error('connect failed'))
		await monitor.pollOnce()
		expect(onAgentOffline).toHaveBeenCalledTimes(1)

		// Recovers and fails past threshold again -> fires a second time
		nowMs = 50_000
		getStatus.mockResolvedValueOnce(makeStatusResponse([]))
		await monitor.pollOnce()
		nowMs = 81_000
		getStatus.mockRejectedValueOnce(new Error('connect failed'))
		await monitor.pollOnce()
		expect(onAgentOffline).toHaveBeenCalledTimes(2)
	})

	it('ignores in-flight poll results after stop() is called', async () => {
		let resolvePoll: (value: AgentStatusResponse) => void = () => undefined
		const onSessionsDiscovered = vi.fn()
		const monitor = new AgentHealthMonitor({
			client: {
				getStatus: () =>
					new Promise<AgentStatusResponse>((resolve) => {
						resolvePoll = resolve
					})
			},
			log: noopLog,
			onSessionsDiscovered,
			onAgentOffline: vi.fn()
		})

		const pollPromise = monitor.pollOnce()
		monitor.stop()
		resolvePoll(makeStatusResponse([makeSummary()]))
		await pollPromise

		expect(onSessionsDiscovered).not.toHaveBeenCalled()
	})
})

describe('UpstreamFrameHandler', () => {
	function createHarness() {
		const runtimes = new Map<string, SessionRuntime>()
		const sse = new SseHub()
		const publishEventSpy = vi.spyOn(sse, 'publishEvent')
		const publishRawSpy = vi.spyOn(sse, 'publishRaw')
		const publishUserSpy = vi.spyOn(sse, 'publishUser')

		const getOrCreateRuntime = (sessionId: string): SessionRuntime => {
			let runtime = runtimes.get(sessionId)
			if (!runtime) {
				runtime = {
					ownerUserId: null,
					ring: new SessionEventRing(),
					appliedModel: null,
					appliedPermission: null,
					pendingApprovals: new Map()
				}
				runtimes.set(sessionId, runtime)
			}
			return runtime
		}
		const registerSessionOwner = (sessionId: string, userId: string) => {
			getOrCreateRuntime(sessionId).ownerUserId = userId
		}

		const handler = new UpstreamFrameHandler({
			db: {} as AppDb,
			sse,
			log: noopLog,
			getRuntime: getOrCreateRuntime
		})

		return {
			handler,
			sse,
			runtimes,
			getOrCreateRuntime,
			registerSessionOwner,
			publishEventSpy,
			publishRawSpy,
			publishUserSpy
		}
	}

	it('projects status, done, error, and title events to ring, sse, and db', () => {
		const h = createHarness()
		h.registerSessionOwner('s-1', 'u-1')

		h.handler.handleFrame({
			type: 'event',
			session_id: 's-1',
			epoch: 'e-1',
			seq: 1,
			kind: 'status',
			payload: { state: 'running' }
		})
		h.handler.handleFrame({
			type: 'event',
			session_id: 's-1',
			epoch: 'e-1',
			seq: 2,
			kind: 'title',
			payload: { title: '新标题' }
		})
		h.handler.handleFrame({
			type: 'event',
			session_id: 's-1',
			epoch: 'e-1',
			seq: 3,
			kind: 'error',
			payload: { message: 'boom' }
		})
		h.handler.handleFrame({
			type: 'event',
			session_id: 's-1',
			epoch: 'e-1',
			seq: 4,
			kind: 'done',
			payload: { aborted: true }
		})

		expect(h.getOrCreateRuntime('s-1').ring.latestSeq).toBe(4)
		expect(h.publishEventSpy).toHaveBeenCalledTimes(4)

		expect(updateSessionStatus).toHaveBeenNthCalledWith(
			1,
			expect.anything(),
			's-1',
			'running',
			expect.objectContaining({ lastRunAt: expect.any(Date) })
		)
		expect(updateSessionStatus).toHaveBeenNthCalledWith(2, expect.anything(), 's-1', 'failed', {
			lastError: 'boom'
		})
		expect(updateSessionStatus).toHaveBeenNthCalledWith(3, expect.anything(), 's-1', 'idle', {
			lastError: null
		})

		expect(h.publishUserSpy).toHaveBeenCalledWith(
			'u-1',
			'session_status',
			expect.objectContaining({ sessionId: 's-1', status: 'running', kind: 'status', seq: 1, epoch: 'e-1' })
		)
		expect(h.publishUserSpy).toHaveBeenCalledWith(
			'u-1',
			'session_title',
			expect.objectContaining({ sessionId: 's-1', title: '新标题', seq: 2, epoch: 'e-1' })
		)
		expect(h.publishUserSpy).toHaveBeenCalledWith(
			'u-1',
			'session_status',
			expect.objectContaining({ sessionId: 's-1', status: 'failed', kind: 'error', lastError: 'boom', seq: 3 })
		)
		expect(h.publishUserSpy).toHaveBeenCalledWith(
			'u-1',
			'session_status',
			expect.objectContaining({
				sessionId: 's-1',
				status: 'idle',
				kind: 'done',
				aborted: true,
				lastError: null,
				seq: 4
			})
		)
		h.sse.close()
	})

	it('applies session_snapshot baseline even when epoch was already synced', () => {
		const h = createHarness()
		h.getOrCreateRuntime('s-1').ring.syncEpoch('e-1')

		h.handler.handleFrame({
			type: 'session_snapshot',
			session_id: 's-1',
			epoch: 'e-1',
			summary: makeSummary({ session_id: 's-1', user_id: 'u-9', epoch: 'e-1' }),
			latest_seq: 1200
		})

		const runtime = h.getOrCreateRuntime('s-1')
		expect(runtime.ownerUserId).toBe('u-9')
		expect(runtime.ring.latestSeq).toBe(1200)
		expect(runtime.ring.planResume(100, 'e-1').resumed).toBe(false)
		h.sse.close()
	})

	it('handles worker_exited for clean and abnormal exits and clears appliedModel', () => {
		const h = createHarness()
		const runtime = h.getOrCreateRuntime('s-1')
		runtime.ownerUserId = 'u-1'
		runtime.appliedModel = { epoch: 'e-1', key: 'k-1' }

		h.handler.handleFrame({
			type: 'worker_exited',
			session_id: 's-1',
			epoch: 'e-1',
			pid: 100,
			exit_code: 0,
			signal: null
		})
		expect(runtime.appliedModel).toBeNull()
		expect(updateSessionStatus).toHaveBeenLastCalledWith(expect.anything(), 's-1', 'idle', {
			lastError: null
		})
		expect(h.publishRawSpy).toHaveBeenLastCalledWith('s-1', 'status', {
			sessionId: 's-1',
			state: 'idle'
		})

		h.handler.handleFrame({
			type: 'worker_exited',
			session_id: 's-1',
			epoch: 'e-1',
			pid: 100,
			exit_code: 137,
			signal: 'SIGKILL'
		})
		expect(updateSessionStatus).toHaveBeenLastCalledWith(expect.anything(), 's-1', 'interrupted', {
			lastError: 'worker exited (137)'
		})
		expect(h.publishUserSpy).toHaveBeenLastCalledWith(
			'u-1',
			'session_status',
			expect.objectContaining({
				sessionId: 's-1',
				status: 'interrupted',
				kind: 'worker_exited',
				lastError: 'worker exited (137)'
			})
		)
		h.sse.close()
	})

	it('marks active sessions interrupted on handleAgentOffline', () => {
		const h = createHarness()
		h.registerSessionOwner('s-1', 'u-1')
		h.registerSessionOwner('s-2', 'u-2')

		h.handler.handleAgentOffline(['s-1', 's-2'])

		expect(updateSessionStatus).toHaveBeenCalledWith(expect.anything(), 's-1', 'interrupted', {
			lastError: 'worker agent unreachable'
		})
		expect(updateSessionStatus).toHaveBeenCalledWith(expect.anything(), 's-2', 'interrupted', {
			lastError: 'worker agent unreachable'
		})
		expect(h.publishRawSpy).toHaveBeenCalledWith('s-1', 'status', {
			sessionId: 's-1',
			state: 'interrupted'
		})
		expect(h.publishUserSpy).toHaveBeenCalledWith(
			'u-2',
			'session_status',
			expect.objectContaining({
				sessionId: 's-2',
				status: 'interrupted',
				kind: 'agent_offline',
				lastError: 'worker agent unreachable'
			})
		)
		h.sse.close()
	})
})
