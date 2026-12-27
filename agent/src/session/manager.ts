// 会话进程池：启动去重（singleflight）、上限控制、空闲回收与退出留痕
// 对应 docs/design.md §8.1 与 §8.2
import { EventEmitter } from 'node:events'
import { loadavg } from 'node:os'
import { osUser, resolveSessionFilePath } from '../paths.ts'
import type { LoadSummary, SessionEventFrame, SessionSummary } from '../protocol/protocol.ts'
import type { EventRing } from '../protocol/ring.ts'
import {
	type LaunchSpec,
	type SessionExitInfo,
	type SessionLogEntry,
	SessionProcess,
	type SessionProcessHandle,
	type SessionResultInfo
} from './process.ts'

/** 会话启动超时：sudo + Node 启动 + 加载 pi 与 MCP，给足余量 */
const READY_TIMEOUT_MS = 30_000
/** 空闲回收时间；控制面重启不影响，Agent 自己也在看 */
const IDLE_TIMEOUT_MS = 15 * 60_000
/** 单 worker 最长生命周期，到期后下一次消息重建 */
const MAX_LIFETIME_MS = 12 * 60 * 60_000
/** 已退出会话的事件留痕 TTL，防止闪断重连立刻 404 */
const EXITED_TTL_MS = 5 * 60_000

/** 已退出会话的短期留痕 */
export type ExitedSession = {
	sessionId: string;
	epoch: string;
	pid: number;
	code: number | null;
	signal: string | null;
	exitedAt: number;
	ring: EventRing;
	summary: SessionSummary;
};

/** 启动会话需要的业务参数，路径由 SessionManager 根据 usersRoot 推导 */
export type StartRequest = {
	sessionId: string;
	userId: string;
	workspaceId: string;
	sessionFile: string | null;
	initConfig: Record<string, unknown>;
};

/** ensure 的返回结果 */
export type EnsureResult = {
	pid: number;
	epoch: string;
	reused: boolean;
	sessionFile: string;
	piSessionId: string;
};

/** SessionManager 对外发射的强类型事件映射 */
export type SessionManagerEventMap = {
	frame: [SessionEventFrame];
	result: [SessionResultInfo];
	log: [SessionLogEntry];
	exit: [SessionExitInfo];
};

/** 可选配置（主要用于单测注入桩工厂与缩短超时） */
export type SessionManagerOptions = {
	createProcess?: (spec: LaunchSpec) => SessionProcessHandle;
	readyTimeoutMs?: number;
	idleTimeoutMs?: number;
	maxLifetimeMs?: number;
	exitedTtlMs?: number;
};

/**
 * 管理本机所有会话子进程。
 * 同一 sessionId 并发或重复 ensure 不会产生第二个进程（singleflight 幂等）。
 */
export class SessionManager extends EventEmitter<SessionManagerEventMap> {
	private readonly sessions = new Map<string, SessionProcessHandle>()
	private readonly pendingStarts = new Map<string, Promise<EnsureResult>>()
	private readonly exited = new Map<string, ExitedSession>()
	private readonly usersRoot: string
	private readonly maxSessions: number
	private readonly createProcess: (spec: LaunchSpec) => SessionProcessHandle
	private readonly readyTimeoutMs: number
	private readonly idleTimeoutMs: number
	private readonly maxLifetimeMs: number
	private readonly exitedTtlMs: number

	constructor(usersRoot: string, maxSessions: number, options?: SessionManagerOptions) {
		super()
		this.usersRoot = usersRoot
		this.maxSessions = maxSessions
		this.createProcess = options?.createProcess ?? ((spec) => new SessionProcess(spec))
		this.readyTimeoutMs = options?.readyTimeoutMs ?? READY_TIMEOUT_MS
		this.idleTimeoutMs = options?.idleTimeoutMs ?? IDLE_TIMEOUT_MS
		this.maxLifetimeMs = options?.maxLifetimeMs ?? MAX_LIFETIME_MS
		this.exitedTtlMs = options?.exitedTtlMs ?? EXITED_TTL_MS
	}

	/** 启动或复用会话进程；并发调用同 sessionId 时等待同一启动 Promise 并返回 reused: true */
	async ensure(request: StartRequest): Promise<EnsureResult> {
		// 1. 已有就绪且存活的进程，直接复用
		const existing = this.sessions.get(request.sessionId)
		if (existing && existing.alive && existing.isReady) {
			return {
				pid: existing.pid,
				epoch: existing.epoch,
				reused: true,
				sessionFile: existing.relativeSessionFile,
				piSessionId: existing.piSessionId,
			}
		}

		// 2. singleflight：同 sessionId 正在启动中时共享同一个启动 Promise，避免重复拉起子进程
		const inflight = this.pendingStarts.get(request.sessionId)
		if (inflight) {
			const started = await inflight
			return { ...started, reused: true }
		}

		// 3. 容量检查包含已就绪与启动中（已占位）的会话，防止并发突破 maxSessions
		if (this.sessions.size >= this.maxSessions) {
			throw new Error(`worker session limit reached: ${this.maxSessions}`)
		}

		const startPromise = this.launchSession(request)
		this.pendingStarts.set(request.sessionId, startPromise)
		try {
			return await startPromise
		} finally {
			// 按 Promise 引用比对后删除，避免误删后续重试写入的新条目
			if (this.pendingStarts.get(request.sessionId) === startPromise) {
				this.pendingStarts.delete(request.sessionId)
			}
		}
	}

	/** 取会话句柄；不存在时返回 undefined，供指令转发使用 */
	get(sessionId: string): SessionProcessHandle | undefined {
		return this.sessions.get(sessionId)
	}

	/** 取刚退出会话的留痕，过期自动清理 */
	getExited(sessionId: string, nowMs = Date.now()): ExitedSession | undefined {
		const entry = this.exited.get(sessionId)
		if (!entry) {
			return undefined
		}
		if (nowMs - entry.exitedAt > this.exitedTtlMs) {
			this.exited.delete(sessionId)
			return undefined
		}
		return entry
	}

	/** 关闭一个会话进程 */
	async shutdown(sessionId: string, graceMs = 10_000): Promise<boolean> {
		const session = this.sessions.get(sessionId)
		if (!session) {
			return false
		}
		await session.shutdown(graceMs)
		if (this.sessions.get(sessionId) === session) {
			this.sessions.delete(sessionId)
		}
		return true
	}

	/** 关闭所有会话进程，用于 Agent 停止或服务端排空 */
	async shutdownAll(graceMs = 10_000): Promise<void> {
		await Promise.all([...this.sessions.keys()].map((sessionId) => this.shutdown(sessionId, graceMs)))
	}

	/** 本机所有会话摘要，写进 snapshot 与 /agent/status */
	summaries(): SessionSummary[] {
		return [...this.sessions.values()].map((session) => session.summary())
	}

	/** 负载摘要，随 /agent/status 上报 */
	load(freeBytes: number): LoadSummary {
		const live = [...this.sessions.values()].filter((session) => session.alive).length
		return { sessions: live, max_sessions: this.maxSessions, load1: loadavg()[0] ?? 0, free_bytes: freeBytes }
	}

	/** 按空闲时间回收会话，并清理过期的退出留痕；由后台定时器调用 */
	reap(nowMs = Date.now()): string[] {
		// 先清理过期的退出留痕，避免长期运行后 exited Map 持续增长
		for (const [sessionId, entry] of this.exited) {
			if (nowMs - entry.exitedAt > this.exitedTtlMs) {
				this.exited.delete(sessionId)
			}
		}

		// 异步触发空闲或超寿会话的优雅关闭，不阻塞本轮扫描
		const reaped: string[] = []
		for (const [sessionId, session] of this.sessions) {
			if (session.isIdleExpired(nowMs, this.idleTimeoutMs, this.maxLifetimeMs)) {
				void session.shutdown(10_000).finally(() => {
					if (this.sessions.get(sessionId) === session) {
						this.sessions.delete(sessionId)
					}
				})
				reaped.push(sessionId)
			}
		}
		return reaped
	}

	private async launchSession(request: StartRequest): Promise<EnsureResult> {
		const resolvedFile = resolveSessionFilePath(
			this.usersRoot,
			request.userId,
			request.workspaceId,
			request.sessionId,
			request.sessionFile,
		)

		// 重新拉起前清除旧的退出留痕，避免重连误读上一次生命周期的墓碑
		this.exited.delete(request.sessionId)

		const spec: LaunchSpec = {
			sessionId: request.sessionId,
			userId: request.userId,
			osUser: osUser(request.userId),
			cwd: `${this.usersRoot}/${request.userId}/workspaces/${request.workspaceId}`,
			agentDir: `${this.usersRoot}/${request.userId}/agent`,
			sessionDir: `${this.usersRoot}/${request.userId}/sessions/${request.workspaceId}`,
			sessionFile: resolvedFile.absolute,
			relativeSessionFile: resolvedFile.relative,
			initConfig: request.initConfig,
		}

		const session = this.createProcess(spec)
		// 仅在会话真正就绪后退出才写入退出留痕并广播 exit，避免启动失败产生假墓碑
		let becameReady = false

		session.on('frame', (frame) => this.emit('frame', frame))
		session.on('result', (result) => this.emit('result', result))
		session.on('log', (log) => this.emit('log', log))
		session.on('exit', (info) => {
			// 仅当 Map 中仍是当前句柄时才移除，防止旧进程的迟到 exit 误删新进程
			if (this.sessions.get(spec.sessionId) === session) {
				this.sessions.delete(spec.sessionId)
			}
			// 未完成 ready 即退出的启动失败不写入 exited 留痕、不广播 exit，避免产生假墓碑
			if (!becameReady) {
				return
			}
			this.exited.set(spec.sessionId, {
				sessionId: spec.sessionId,
				epoch: info.epoch,
				pid: info.pid,
				code: info.code,
				signal: info.signal,
				exitedAt: Date.now(),
				ring: session.ring,
				summary: session.summary(),
			})
			this.emit('exit', info)
		})

		this.sessions.set(spec.sessionId, session)
		try {
			const pid = await session.start()
			await session.waitReady(this.readyTimeoutMs)
			becameReady = true
			return {
				pid,
				epoch: session.epoch,
				reused: false,
				sessionFile: resolvedFile.relative,
				piSessionId: session.piSessionId,
			}
		} catch (error) {
			// 启动或 waitReady 失败时回滚占位并尝试关闭子进程，防止僵尸进程长期占用槽位
			if (this.sessions.get(spec.sessionId) === session) {
				this.sessions.delete(spec.sessionId)
			}
			await session.shutdown(2_000).catch(() => undefined)
			throw error
		}
	}
}
