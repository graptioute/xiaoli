// SessionManager 并发 ensure 去重、启动失败清理、退出留痕与空闲回收测试
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import type { DownFrame } from '../src/protocol/frames.ts'
import type { SessionSummary } from '../src/protocol/protocol.ts'
import { EventRing } from '../src/protocol/ring.ts'
import { SessionManager, type StartRequest } from '../src/session/manager.ts'
import type { LaunchSpec, SessionProcessEventMap, SessionProcessHandle } from '../src/session/process.ts'

class FakeProcess extends EventEmitter<SessionProcessEventMap> implements SessionProcessHandle {
	readonly spec: LaunchSpec
	readonly epoch: string
	readonly ring: EventRing
	pid = -1
	piSessionId = ''
	alive = false
	isReady = false
	idleExpired = false
	shutdownCalls = 0
	private readonly onStart?: () => Promise<number>
	private readonly onWaitReady?: () => Promise<void>

	constructor(
		spec: LaunchSpec,
		epoch: string,
		hooks?: { onStart?: () => Promise<number>; onWaitReady?: () => Promise<void> },
	) {
		super()
		this.spec = spec
		this.epoch = epoch
		this.ring = new EventRing(spec.sessionId)
		this.onStart = hooks?.onStart
		this.onWaitReady = hooks?.onWaitReady
	}

	get relativeSessionFile(): string {
		return this.spec.relativeSessionFile
	}

	async start(): Promise<number> {
		this.alive = true
		this.pid = this.onStart ? await this.onStart() : 1001
		return this.pid
	}

	async waitReady(): Promise<void> {
		if (this.onWaitReady) {
			await this.onWaitReady()
		}
		this.isReady = true
		this.piSessionId = `pi-${this.epoch}`
	}

	async send(_frame: DownFrame): Promise<void> {
		// no-op
	}

	async shutdown(): Promise<void> {
		this.shutdownCalls++
		if (!this.alive) {
			return
		}
		this.alive = false
		this.isReady = false
		this.emit('exit', {
			sessionId: this.spec.sessionId,
			epoch: this.epoch,
			pid: this.pid,
			code: 0,
			signal: null,
		})
	}

	summary(): SessionSummary {
		return {
			session_id: this.spec.sessionId,
			user_id: this.spec.userId,
			epoch: this.epoch,
			pid: this.pid,
			state: 'idle',
			started_at: '2026-01-01T00:00:00.000Z',
			last_seen_at: '2026-01-01T00:00:00.000Z',
		}
	}

	isIdleExpired(): boolean {
		return this.idleExpired
	}
}

function makeRequest(sessionId = 'sess-1'): StartRequest {
	return {
		sessionId,
		userId: 'user-1234',
		workspaceId: 'ws-1',
		sessionFile: null,
		initConfig: {},
	}
}

describe('SessionManager', () => {
	it('并发 ensure 同一 sessionId 时只拉起一个进程，后到者等待就绪并返回 reused: true', async () => {
		let createdCount = 0
		let releaseReady!: () => void
		const readyGate = new Promise<void>((resolve) => {
			releaseReady = resolve
		})

		const manager = new SessionManager('/tmp/users', 4, {
			createProcess: (spec) => {
				createdCount++
				return new FakeProcess(spec, `e-${createdCount}`, {
					onWaitReady: () => readyGate,
				})
			},
		})

		const p1 = manager.ensure(makeRequest('sess-1'))
		const p2 = manager.ensure(makeRequest('sess-1'))

		await new Promise((r) => setImmediate(r))
		releaseReady()

		const [r1, r2] = await Promise.all([p1, p2])
		assert.equal(createdCount, 1)
		assert.equal(r1.reused, false)
		assert.equal(r2.reused, true)
		assert.equal(r1.epoch, r2.epoch)
		assert.equal(r2.piSessionId, 'pi-e-1')
	})

	it('启动或 waitReady 失败时清理进程且不生成 exited 留痕，允许后续重试', async () => {
		let attempt = 0
		const processes: FakeProcess[] = []
		const exits: string[] = []

		const manager = new SessionManager('/tmp/users', 4, {
			createProcess: (spec) => {
				attempt++
				const proc = new FakeProcess(spec, `e-${attempt}`, {
					onWaitReady: attempt === 1 ? async () => {
						throw new Error('init boom')
					} : undefined,
				})
				processes.push(proc)
				return proc
			},
		})
		manager.on('exit', (info) => exits.push(info.epoch))

		await assert.rejects(() => manager.ensure(makeRequest('sess-1')), /init boom/)
		assert.equal(processes[0]?.shutdownCalls, 1)
		assert.equal(manager.get('sess-1'), undefined)
		assert.equal(manager.getExited('sess-1'), undefined)
		assert.deepEqual(exits, [])

		const ok = await manager.ensure(makeRequest('sess-1'))
		assert.equal(ok.reused, false)
		assert.equal(ok.epoch, 'e-2')
	})

	it('达到 maxSessions 上限时拒绝新建会话', async () => {
		const manager = new SessionManager('/tmp/users', 1, {
			createProcess: (spec) => new FakeProcess(spec, `e-${spec.sessionId}`),
		})
		await manager.ensure(makeRequest('sess-1'))
		await assert.rejects(() => manager.ensure(makeRequest('sess-2')), /worker session limit reached: 1/)
	})

	it('就绪后退出写入 exited 留痕并在 TTL 过期后清理，reap 仅回收过期空闲会话', async () => {
		const processes = new Map<string, FakeProcess>()
		const exits: string[] = []

		const manager = new SessionManager('/tmp/users', 4, {
			exitedTtlMs: 1000,
			createProcess: (spec) => {
				const proc = new FakeProcess(spec, `e-${spec.sessionId}`)
				processes.set(spec.sessionId, proc)
				return proc
			},
		})
		manager.on('exit', (info) => exits.push(info.sessionId))

		await manager.ensure(makeRequest('s-idle'))
		await manager.ensure(makeRequest('s-busy'))

		processes.get('s-idle')!.idleExpired = true
		processes.get('s-busy')!.idleExpired = false

		const reaped = manager.reap(Date.now())
		assert.deepEqual(reaped, ['s-idle'])

		await new Promise((r) => setImmediate(r))
		assert.deepEqual(exits, ['s-idle'])
		const tombstone = manager.getExited('s-idle')
		assert.ok(tombstone)
		assert.equal(manager.getExited('s-idle', tombstone.exitedAt + 1001), undefined)
		assert.ok(manager.get('s-busy'))
	})
})
