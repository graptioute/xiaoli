import type { FastifyBaseLogger } from 'fastify'
import { WebSocket } from 'ws'
import { AppError, Errors } from '../../lib/errors.ts'
import type { SessionClientFrame, SessionServerFrame } from '../../protocol/protocol.ts'
import { PendingCommandTracker } from './pending-commands.ts'

/**
 * 单条上游 WS 连接的显式五态状态机：
 * - `idle`：无活跃连接且未排队重连（初始态、或切 `epoch`/非 404 握手失败后）；
 * - `connecting`：握手进行中，复用 `promise` 避免并发重复建连；
 * - `open`：连接已就绪，可收发指令帧；
 * - `reconnecting`：异常断线后处于退避定时器等待中；
 * - `closed`：永久关闭终态（主动关闭、404、`close(1000)` 或 `worker_exited`），不再重连。
 */
type ConnectionState =
	| { kind: 'idle' }
	| { kind: 'connecting'; ws: WebSocket; promise: Promise<void>; reject: (err: Error) => void }
	| { kind: 'open'; ws: WebSocket }
	| { kind: 'reconnecting'; timer: NodeJS.Timeout }
	| { kind: 'closed' }

/**
 * 单个会话到 Worker Agent 的全双工 WebSocket 连接封装。
 * 自身维护用于重连 URL `?from_seq=...&epoch=...` 的游标，与下游 `SessionEventRing` 相互独立。
 */
class SessionConnection {
	private readonly sessionId: string
	private readonly agentHttpUrl: string
	private readonly joinToken: string | null
	private readonly log: FastifyBaseLogger
	private readonly onFrame: (frame: SessionServerFrame) => void
	private readonly onClosedPermanently: (sessionId: string, conn: SessionConnection) => void
	private readonly pending = new PendingCommandTracker()

	private epoch: string | null
	private lastSeq = 0
	private attempt = 0
	private state: ConnectionState = { kind: 'idle' }

	constructor(params: {
		sessionId: string
		agentHttpUrl: string
		joinToken: string | null
		log: FastifyBaseLogger
		onFrame: (frame: SessionServerFrame) => void
		onClosedPermanently: (sessionId: string, conn: SessionConnection) => void
		epoch?: string
	}) {
		this.sessionId = params.sessionId
		this.agentHttpUrl = params.agentHttpUrl
		this.joinToken = params.joinToken
		this.log = params.log
		this.onFrame = params.onFrame
		this.onClosedPermanently = params.onClosedPermanently
		this.epoch = params.epoch ?? null
	}

	get isClosed(): boolean {
		return this.state.kind === 'closed'
	}

	/**
	 * 同步会话最新的 Worker 进程 `epoch`。
	 * 若 `epoch` 变化说明子进程已重建：重置 `lastSeq` 与重连计数、拒绝旧挂起命令并强制断开旧 socket。
	 */
	updateEpoch(epoch: string): void {
		if (this.state.kind === 'closed') {
			return
		}
		if (this.epoch === null) {
			this.epoch = epoch
			return
		}
		if (this.epoch === epoch) {
			return
		}

		// epoch 变化说明 Worker 子进程已重建：重置游标/退避计数，并强制断开旧 socket 与挂起命令
		this.epoch = epoch
		this.lastSeq = 0
		this.attempt = 0

		this.resetActiveResources(
			new AppError(502, 'internal_error', 'Worker session epoch changed'),
			'terminate'
		)
		this.state = { kind: 'idle' }
	}

	/** 确保连接处于 `open` 状态；`reconnecting` 时取消退避立即重连，`connecting` 时复用原握手 Promise。 */
	ensureConnected(timeoutMs = 10_000): Promise<void> {
		if (this.state.kind === 'closed') {
			return Promise.reject(new AppError(502, 'internal_error', 'Worker session stream closed'))
		}
		if (this.state.kind === 'open' && this.state.ws.readyState === WebSocket.OPEN) {
			return Promise.resolve()
		}
		// 处于退避等待时取消定时器，改为立即重连
		if (this.state.kind === 'reconnecting') {
			clearTimeout(this.state.timer)
			this.state = { kind: 'idle' }
		}

		// 若已有进行中的握手则复用同一 Promise，避免并发重复建连
		const connecting =
			this.state.kind === 'connecting' ? this.state.promise : this.openSocket()

		return new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				reject(new AppError(502, 'internal_error', 'Timed out connecting to worker session stream'))
			}, timeoutMs)
			timer.unref()

			connecting.then(
				() => {
					clearTimeout(timer)
					resolve()
				},
				(err: unknown) => {
					clearTimeout(timer)
					reject(err)
				}
			)
		})
	}

	async sendCommand(frame: SessionClientFrame, timeoutMs = 10_000): Promise<void> {
		const ws = await this.requireOpenSocket(timeoutMs)
		await this.pending.sendAndWaitAck(ws, frame, timeoutMs)
	}

	async sendCommandAndWaitResult(frame: SessionClientFrame, timeoutMs = 15_000): Promise<void> {
		const ws = await this.requireOpenSocket(timeoutMs)
		await this.pending.sendAndWaitResult(ws, frame, timeoutMs)
	}

	close(): void {
		this.closePermanently(
			new AppError(502, 'internal_error', 'Worker session stream closed'),
			'close'
		)
	}

	private async requireOpenSocket(timeoutMs: number): Promise<WebSocket> {
		await this.ensureConnected(timeoutMs)
		if (this.state.kind !== 'open' || this.state.ws.readyState !== WebSocket.OPEN) {
			throw new AppError(502, 'internal_error', 'Worker session stream is not open')
		}
		return this.state.ws
	}

	/** 校验事件是否来自当前仍生效的 socket，防止已淘汰/已关闭的旧实例触发竞态回调。 */
	private isActiveSocket(ws: WebSocket): boolean {
		return (
			(this.state.kind === 'connecting' || this.state.kind === 'open') &&
			this.state.ws === ws
		)
	}

	/** 摘除 socket 全部监听并挂载空 error 处理，避免关闭过程中的迟到事件或未捕获异常崩溃进程。 */
	private detachSocket(ws: WebSocket, mode: 'close' | 'terminate'): void {
		ws.removeAllListeners()
		ws.on('error', () => undefined)
		if (mode === 'terminate') {
			ws.terminate()
		} else if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
			ws.close(1000, 'client closing')
		}
	}

	private resetActiveResources(err: Error, mode: 'close' | 'terminate'): void {
		const prev = this.state
		if (prev.kind === 'reconnecting') {
			clearTimeout(prev.timer)
		}
		this.pending.rejectAll(err)
		if (prev.kind === 'connecting') {
			prev.reject(err)
			this.detachSocket(prev.ws, mode)
		} else if (prev.kind === 'open') {
			this.detachSocket(prev.ws, mode)
		}
	}

	/** 幂等切换到 `closed` 终态并清理资源；是否从连接池移除由调用点显式通知 `onClosedPermanently`。 */
	private closePermanently(err: Error, mode: 'close' | 'terminate'): void {
		if (this.state.kind === 'closed') {
			return
		}
		this.resetActiveResources(err, mode)
		this.state = { kind: 'closed' }
	}

	private buildUrl(): string {
		const u = new URL(this.agentHttpUrl)
		u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
		u.pathname = `/sessions/${encodeURIComponent(this.sessionId)}`
		u.search = ''
		u.searchParams.set('from_seq', String(this.lastSeq + 1))
		if (this.epoch) {
			u.searchParams.set('epoch', this.epoch)
		}
		return u.toString()
	}

	private openSocket(): Promise<void> {
		const headers: Record<string, string> = {}
		if (this.joinToken) {
			headers['Authorization'] = `Bearer ${this.joinToken}`
		}

		const wsUrl = this.buildUrl()
		const ws = new WebSocket(wsUrl, { headers })

		let settled = false
		let rejectConnect: (err: Error) => void = () => undefined

		const promise = new Promise<void>((resolve, reject) => {
			const finishResolve = () => {
				if (settled) {
					return
				}
				settled = true
				resolve()
			}
			const finishReject = (err: Error) => {
				if (settled) {
					return
				}
				settled = true
				reject(err)
			}
			rejectConnect = finishReject

			ws.on('open', () => {
				// 忽略已淘汰/已关闭 socket 的迟到事件
				if (!this.isActiveSocket(ws)) {
					return
				}
				this.attempt = 0
				this.state = { kind: 'open', ws }
				this.log.info({ sessionId: this.sessionId, wsUrl }, 'connected to worker session stream')
				finishResolve()
			})

			ws.on('unexpected-response', (_req, res) => {
				res.resume()
				if (!this.isActiveSocket(ws)) {
					this.detachSocket(ws, 'terminate')
					return
				}
				if (res.statusCode === 404) {
					// 404 表示会话进程已不存在，直接进入终态且不再自动重连
					const err = Errors.notFound('Worker session not running')
					this.closePermanently(err, 'terminate')
					this.onClosedPermanently(this.sessionId, this)
				} else {
					// 其他 HTTP 异常回落到 idle，允许后续调用再次发起建连
					const err = new AppError(
						502,
						'internal_error',
						`Worker agent WS error (${res.statusCode ?? 'unknown'})`
					)
					this.detachSocket(ws, 'terminate')
					this.state = { kind: 'idle' }
					finishReject(err)
				}
			})

			ws.on('message', (raw) => {
				if (!this.isActiveSocket(ws)) {
					return
				}
				try {
					const frame = JSON.parse(raw.toString('utf8')) as SessionServerFrame
					this.handleFrame(frame)
				} catch (err) {
					this.log.warn({ err, sessionId: this.sessionId }, 'worker session stream frame error')
				}
			})

			ws.on('error', (err) => {
				if (!this.isActiveSocket(ws)) {
					return
				}
				this.log.warn({ err: err.message, sessionId: this.sessionId }, 'worker session stream error')
				finishReject(new AppError(502, 'internal_error', `Worker session stream error: ${err.message}`))
			})

			ws.on('close', (code) => {
				if (!this.isActiveSocket(ws)) {
					return
				}
				this.pending.rejectAll(new AppError(502, 'internal_error', 'Worker session stream disconnected'))
				finishReject(new AppError(502, 'internal_error', `Worker session stream closed (${code})`))

				if (code === 1000) {
					// 关闭码 1000 为正常结束（如服务端主动下线会话），永久关闭不重连
					this.state = { kind: 'closed' }
					this.onClosedPermanently(this.sessionId, this)
					return
				}
				// 非正常断开后先退回 idle 再安排抖动指数退避重连
				this.state = { kind: 'idle' }
				this.scheduleReconnect()
			})
		})

		this.state = { kind: 'connecting', ws, promise, reject: rejectConnect }
		return promise
	}

	private handleFrame(frame: SessionServerFrame): void {
		if (frame.type === 'ack') {
			this.pending.handleAck(frame.req_id, frame.ok, frame.error)
			return
		}

		if (frame.type === 'event') {
			if (this.epoch !== frame.epoch) {
				this.epoch = frame.epoch
				this.lastSeq = 0
			}
			// 按 (epoch, seq) 幂等去重，防止重连补发与实时推送交界处重复消费
			if (frame.seq <= this.lastSeq) {
				return
			}
			this.lastSeq = frame.seq
			this.onFrame(frame)
			return
		}

		if (frame.type === 'session_snapshot') {
			this.epoch = frame.epoch
			this.lastSeq = frame.latest_seq
			this.onFrame(frame)
			return
		}

		if (frame.type === 'result') {
			this.pending.handleResult(frame.req_id, frame.ok, frame.error)
			this.onFrame(frame)
			return
		}

		if (frame.type === 'worker_exited') {
			// 先进入 closed 终态再通知上游，确保随后的 socket close 不会触发重连
			this.closePermanently(
				new AppError(502, 'internal_error', 'Worker session exited'),
				'close'
			)
			this.onFrame(frame)
			this.onClosedPermanently(this.sessionId, this)
		}
	}

	/**
	 * 按抖动指数退避安排自动重连：上限 15s（`min(1000 * 2^attempt, 15_000)` + 100ms 基础抖动）。
	 * 仅在 `idle` 态生效，确保任意时刻最多存在一个重连定时器。
	 */
	private scheduleReconnect(): void {
		// 仅允许在 idle 态调度，保证任意时刻最多存在一个重连定时器
		if (this.state.kind !== 'idle') {
			return
		}
		const capMs = Math.min(1000 * 2 ** this.attempt, 15_000)
		this.attempt += 1
		const delayMs = 100 + Math.floor(Math.random() * capMs)
		const timer = setTimeout(() => {
			// 回调时复核状态，避免已被 ensureConnected 或 close 抢先切换后重复建连
			if (this.state.kind !== 'reconnecting') {
				return
			}
			this.state = { kind: 'idle' }
			this.openSocket().catch(() => undefined)
		}, delayMs)
		timer.unref()
		this.state = { kind: 'reconnecting', timer }
	}
}

/** 按 `sessionId` 管理所有活跃 `SessionConnection` 的上游 WS 连接池。 */
export class SessionConnectionPool {
	private readonly agentHttpUrl: string
	private readonly joinToken: string | null
	private readonly log: FastifyBaseLogger
	private readonly onFrame: (frame: SessionServerFrame) => void
	private readonly connections = new Map<string, SessionConnection>()

	constructor(
		agentHttpUrl: string,
		joinToken: string | null,
		log: FastifyBaseLogger,
		onFrame: (frame: SessionServerFrame) => void
	) {
		this.agentHttpUrl = agentHttpUrl
		this.joinToken = joinToken
		this.log = log
		this.onFrame = onFrame
	}

	ensureConnected(sessionId: string, epoch?: string, timeoutMs?: number): Promise<void> {
		return this.getOrCreate(sessionId, epoch).ensureConnected(timeoutMs)
	}

	/**
	 * 供健康巡检在发现活跃会话时调用：统一经 `getOrCreate` 同步 `epoch` 并触发 `ensureConnected`，
	 * 避免处于 `idle` 或 `reconnecting` 的已有连接漏掉重连。
	 */
	attachIfNeeded(sessionId: string, epoch: string): void {
		this.getOrCreate(sessionId, epoch)
			.ensureConnected()
			.catch((err: unknown) => {
				this.log.warn({ err, sessionId }, 'failed to attach to running worker session')
			})
	}

	sendCommand(sessionId: string, frame: SessionClientFrame, timeoutMs?: number): Promise<void> {
		return this.getOrCreate(sessionId).sendCommand(frame, timeoutMs)
	}

	sendCommandAndWaitResult(
		sessionId: string,
		frame: SessionClientFrame,
		timeoutMs?: number
	): Promise<void> {
		return this.getOrCreate(sessionId).sendCommandAndWaitResult(frame, timeoutMs)
	}

	activeSessionIds(): string[] {
		return [...this.connections.keys()]
	}

	closeAll(): void {
		for (const conn of this.connections.values()) {
			conn.close()
		}
		this.connections.clear()
	}

	private getOrCreate(sessionId: string, epoch?: string): SessionConnection {
		const existing = this.connections.get(sessionId)
		if (existing && !existing.isClosed) {
			if (epoch) {
				existing.updateEpoch(epoch)
			}
			return existing
		}

		const conn = new SessionConnection({
			sessionId,
			agentHttpUrl: this.agentHttpUrl,
			joinToken: this.joinToken,
			log: this.log,
			onFrame: this.onFrame,
			onClosedPermanently: (id, target) => {
				if (this.connections.get(id) === target) {
					this.connections.delete(id)
				}
			},
			epoch
		})
		this.connections.set(sessionId, conn)
		return conn
	}
}
