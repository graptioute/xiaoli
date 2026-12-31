// 单个会话子进程的生命周期：启动、转发指令、收集事件与优雅退出
// 对应 docs/design.md §8.2 与 §8.3.2
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { type DownFrame, encodeFrame, readFrames, type UpFrame } from '../protocol/frames.ts'
import type { PendingApprovalPayload, Seq, SessionEventFrame, SessionState, SessionSummary } from '../protocol/protocol.ts'
import { EventRing } from '../protocol/ring.ts'

/** 启动一个会话进程所需的全部参数，由 SessionManager 推导路径后组装 */
export type LaunchSpec = {
	sessionId: string;
	userId: string;
	osUser: string;
	cwd: string;
	agentDir: string;
	sessionDir: string;
	sessionFile: string | null;
	relativeSessionFile: string;
	initConfig: Record<string, unknown>;
};

/** 会话子进程退出事件载荷 */
export type SessionExitInfo = {
	sessionId: string;
	epoch: string;
	pid: number;
	code: number | null;
	signal: string | null;
};

/** 会话子进程指令执行结果事件载荷 */
export type SessionResultInfo = {
	sessionId: string;
	epoch: string;
	req_id: string;
	ok: boolean;
	error?: string;
};

/** 会话子进程日志事件载荷 */
export type SessionLogEntry = {
	level: 'info' | 'warn' | 'error';
	message: string;
};

/** SessionProcess 对外发射的强类型事件映射 */
export type SessionProcessEventMap = {
	ready: [];
	frame: [SessionEventFrame];
	result: [SessionResultInfo];
	log: [SessionLogEntry];
	exit: [SessionExitInfo];
};

/** SessionManager 持有的最小子进程句柄契约（便于单测注入桩实现） */
export interface SessionProcessHandle {
	readonly epoch: string;
	readonly ring: EventRing;
	readonly pid: number;
	readonly piSessionId: string;
	readonly relativeSessionFile: string;
	readonly alive: boolean;
	readonly isReady: boolean;
	start(): Promise<number>;
	waitReady(timeoutMs: number): Promise<void>;
	send(frame: DownFrame): Promise<void>;
	shutdown(graceMs: number): Promise<void>;
	summary(): SessionSummary;
	isIdleExpired(nowMs: number, idleTimeoutMs: number, maxLifetimeMs: number): boolean;
	on<K extends keyof SessionProcessEventMap>(event: K, listener: (...args: SessionProcessEventMap[K]) => void): this;
}

type ProcessPhase = 'created' | 'starting' | 'ready' | 'stopping' | 'exited';

/**
 * 单个会话子进程的句柄：经 sudo + run-worker 降权拉起 session-proc，
 * 负责分配单调递增的 seq、维护本地 EventRing 并上报状态变化。
 */
export class SessionProcess extends EventEmitter<SessionProcessEventMap> implements SessionProcessHandle {
	readonly spec: LaunchSpec
	readonly epoch: string = randomUUID()
	readonly ring: EventRing

	private child: ChildProcessWithoutNullStreams | null = null
	private phase: ProcessPhase = 'created'
	private state: SessionState = 'idle'
	private readonly startedAtMs = Date.now()
	private lastSeenAtMs = Date.now()
	private nextSeq: Seq = 1
	private initError: string | null = null
	private _piSessionId = ''
	private readonly pendingApprovals = new Map<string, PendingApprovalPayload>()

	constructor(spec: LaunchSpec) {
		super()
		this.spec = spec
		this.ring = new EventRing(spec.sessionId)
	}

	get pid(): number {
		return this.child?.pid ?? -1
	}

	get piSessionId(): string {
		return this._piSessionId
	}

	get relativeSessionFile(): string {
		return this.spec.relativeSessionFile
	}

	get alive(): boolean {
		return this.child !== null && this.phase !== 'exited'
	}

	get isReady(): boolean {
		return this.phase === 'ready'
	}

	/** 以用户身份启动会话进程并下发 init；成功时返回 pid */
	async start(): Promise<number> {
		if (this.phase !== 'created') {
			throw new Error('session already started')
		}
		this.phase = 'starting'

		// 经 sudo + root 所有的 run-worker 降权到目标用户的 xiaoli-u-* 系统账号
		const child = spawn(
			'/usr/bin/sudo',
			['-n', '-u', this.spec.osUser, '/opt/xiaoli/bin/run-worker', 'session', this.spec.sessionId],
			{ stdio: ['pipe', 'pipe', 'pipe'] },
		) as ChildProcessWithoutNullStreams

		this.child = child

		// 捕获 spawn 自身失败（如二进制缺失/权限异常），避免未处理 error 打崩 Agent 进程
		child.on('error', (error) => {
			this.initError ??= error.message
			this.emit('log', { level: 'error', message: `session ${this.spec.sessionId} spawn error: ${error.message}` })
			this.markExited(child.pid ?? -1, null, null)
		})

		child.stderr.on('data', (chunk: Buffer) => {
			this.emit('log', { level: 'warn', message: chunk.toString('utf8').trimEnd() })
		})

		child.on('exit', (code, signal) => {
			this.markExited(child.pid ?? -1, code, signal)
		})

		// 先启动 stdout 帧消费再下发 init，避免错过子进程过早返回的 ready 或 init 失败帧
		void this.pump(child)
		await this.send({
			type: 'init',
			session_id: this.spec.sessionId,
			user_id: this.spec.userId,
			config: {
				...this.spec.initConfig,
				cwd: this.spec.cwd,
				agent_dir: this.spec.agentDir,
				session_dir: this.spec.sessionDir,
				session_file: this.spec.sessionFile,
			},
		})
		return child.pid ?? -1
	}

	/** 等待会话进程发出 ready；若提前退出则优先带出 init 错误原因 */
	waitReady(timeoutMs: number): Promise<void> {
		if (this.phase === 'ready') {
			return Promise.resolve()
		}
		if (this.phase === 'exited') {
			return Promise.reject(this.buildExitBeforeReadyError())
		}
		return new Promise((resolvePromise, reject) => {
			// 统一清理定时器与 ready / exit 两个监听，防止任意分支先触发后泄漏
			const cleanup = () => {
				clearTimeout(timer)
				this.off('ready', onReady)
				this.off('exit', onExit)
			}
			const onReady = () => {
				cleanup()
				resolvePromise()
			}
			const onExit = () => {
				cleanup()
				reject(this.buildExitBeforeReadyError())
			}
			const timer = setTimeout(() => {
				cleanup()
				reject(new Error(`session ${this.spec.sessionId} did not become ready in ${timeoutMs}ms`))
			}, timeoutMs)

			this.once('ready', onReady)
			this.once('exit', onExit)
		})
	}

	/** 下发一条控制帧；进程不在或管道不可写时直接报错，不排队 */
	async send(frame: DownFrame): Promise<void> {
		const child = this.child
		if (!child || !child.stdin.writable) {
			throw new Error('session process is not running')
		}
		child.stdin.write(encodeFrame(frame))
	}

	/** 优雅关闭：先发 shutdown，超时后再发 SIGTERM */
	async shutdown(graceMs: number): Promise<void> {
		const child = this.child
		if (!child || this.phase === 'exited') {
			return
		}
		this.phase = 'stopping'
		this.state = 'stopping'
		// 先发 shutdown 帧让子进程等待在途 prompt 收尾后再退出；超时则退回 SIGTERM
		try {
			child.stdin.write(encodeFrame({ type: 'shutdown', req_id: 'shutdown' }))
		} catch {
			// stdin 已关闭，直接等待退出或触发信号
		}

		await new Promise<void>((resolvePromise) => {
			const onExit = () => {
				clearTimeout(timer)
				resolvePromise()
			}
			const timer = setTimeout(() => {
				child.off('exit', onExit)
				child.kill('SIGTERM')
				resolvePromise()
			}, graceMs)
			child.once('exit', onExit)
		})
	}

	/** 判断当前会话是否处于 idle 状态且已达到空闲回收或最长存活阈值 */
	isIdleExpired(nowMs: number, idleTimeoutMs: number, maxLifetimeMs: number): boolean {
		if (this.phase !== 'ready' || this.state !== 'idle') {
			return false
		}
		return nowMs - this.lastSeenAtMs > idleTimeoutMs || nowMs - this.startedAtMs > maxLifetimeMs
	}

	/** 返回当前会话对外状态摘要 */
	summary(): SessionSummary {
		return {
			session_id: this.spec.sessionId,
			user_id: this.spec.userId,
			epoch: this.epoch,
			pid: this.pid,
			state: this.state,
			started_at: new Date(this.startedAtMs).toISOString(),
			last_seen_at: new Date(this.lastSeenAtMs).toISOString(),
			pending_approvals: [...this.pendingApprovals.values()],
		}
	}

	private buildExitBeforeReadyError(): Error {
		if (this.initError) {
			return new Error(`session ${this.spec.sessionId} failed to initialize: ${this.initError}`)
		}
		return new Error(`session ${this.spec.sessionId} exited before ready`)
	}

	private markExited(pid: number, code: number | null, signal: string | null): void {
		if (this.phase === 'exited') {
			return
		}
		this.phase = 'exited'
		this.state = 'failed'
		this.child = null
		this.pendingApprovals.clear()
		this.emit('exit', {
			sessionId: this.spec.sessionId,
			epoch: this.epoch,
			pid,
			code,
			signal,
		})
	}

	private async pump(child: ChildProcessWithoutNullStreams): Promise<void> {
		try {
			for await (const frame of readFrames<UpFrame>(child.stdout)) {
				this.handle(frame)
			}
		} catch (error) {
			this.emit('log', {
				level: 'error',
				message: `session ${this.spec.sessionId} protocol error: ${(error as Error).message}`,
			})
			child.kill('SIGTERM')
		}
	}

	private handle(frame: UpFrame): void {
		this.lastSeenAtMs = Date.now()

		if (frame.type === 'ready') {
			this.phase = 'ready'
			this.state = 'idle'
			this._piSessionId = frame.pi_session_id ?? ''
			this.emit('ready')
			return
		}

		if (frame.type === 'event') {
			this.trackPendingApproval(frame.kind, frame.payload)
			this.applyEventState(frame.kind, frame.payload)
			// 平台 seq 统一在 Agent 侧按 epoch 单调递增分配，并先写入本地 EventRing 供重连补发
			const upstream: SessionEventFrame = {
				type: 'event',
				session_id: this.spec.sessionId,
				epoch: this.epoch,
				seq: this.nextSeq++,
				kind: frame.kind,
				payload: frame.payload,
			}
			this.ring.push(upstream)
			this.emit('frame', upstream)
			return
		}

		if (frame.type === 'result') {
			// init 失败只暂存错误原因供 waitReady 透传，不向控制面广播无订阅者的 result 帧
			if (frame.req_id === 'init' && !frame.ok) {
				this.initError = frame.error ?? 'session init failed'
				return
			}
			// 普通命令 result（如 set_model / abort）不覆写会话运行 state，由事件流驱动
			this.emit('result', {
				sessionId: this.spec.sessionId,
				epoch: this.epoch,
				req_id: frame.req_id,
				ok: frame.ok,
				...(frame.error !== undefined ? { error: frame.error } : {}),
			})
			return
		}

		this.emit('log', { level: frame.level, message: frame.message })
	}

	private trackPendingApproval(kind: SessionEventFrame['kind'], payload: unknown): void {
		if (kind === 'done') {
			this.pendingApprovals.clear()
			return
		}
		if (kind === 'approval_requested' && typeof payload === 'object' && payload !== null) {
			const candidate = payload as Partial<PendingApprovalPayload>
			if (
				typeof candidate.approval_id === 'string' &&
				candidate.approval_id.length > 0 &&
				typeof candidate.call_id === 'string' &&
				typeof candidate.tool_name === 'string' &&
				typeof candidate.reason === 'string' &&
				typeof candidate.created_at === 'string' &&
				typeof candidate.expires_at === 'string'
			) {
				this.pendingApprovals.set(candidate.approval_id, {
					approval_id: candidate.approval_id,
					call_id: candidate.call_id,
					tool_name: candidate.tool_name,
					args_summary: candidate.args_summary,
					...(candidate.target_mode ? { target_mode: candidate.target_mode } : {}),
					reason: candidate.reason,
					created_at: candidate.created_at,
					expires_at: candidate.expires_at,
				})
			}
			return
		}
		if (kind === 'approval_resolved' && typeof payload === 'object' && payload !== null) {
			const approvalId = (payload as { approval_id?: unknown }).approval_id
			if (typeof approvalId === 'string') {
				this.pendingApprovals.delete(approvalId)
			}
		}
	}

	private applyEventState(kind: SessionEventFrame['kind'], payload: unknown): void {
		if (kind === 'done') {
			this.state = 'idle'
			return
		}
		if (kind === 'status') {
			const next = (payload as { state?: unknown } | null)?.state
			if (next === 'running' || next === 'idle') {
				this.state = next
			}
			return
		}
		// approval_requested / approval_resolved 等事件均保持 running，避免等待人工审批期间触发空闲回收
		this.state = 'running'
	}
}
