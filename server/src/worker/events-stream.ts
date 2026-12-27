import type {FastifyBaseLogger} from 'fastify'
import {WebSocket} from 'ws'
import {AppError, Errors} from '../lib/errors.ts'
import type {SessionClientFrame, SessionServerFrame} from '../protocol/protocol.ts'

type PendingAck = {
	resolve: () => void
	reject: (err: Error) => void
	timer: NodeJS.Timeout
}

type PendingResult = {
	resolve: () => void
	reject: (err: Error) => void
	timer: NodeJS.Timeout
}

export class SessionStream {
	private readonly sessionId: string
	private readonly agentHttpUrl: string
	private readonly joinToken: string | null
	private readonly log: FastifyBaseLogger
	private readonly onFrame: (frame: SessionServerFrame) => void
	private readonly onClosedPermanently: (sessionId: string, stream: SessionStream) => void

	private epoch: string | null = null
	private lastSeq = 0
	private socket: WebSocket | null = null
	private connectPromise: Promise<void> | null = null
	private rejectPendingConnect: ((err: Error) => void) | null = null
	private reconnectTimer: NodeJS.Timeout | null = null
	private attempt = 0
	private closed = false
	private readonly pendingAcks = new Map<string, PendingAck>()
	private readonly pendingResults = new Map<string, PendingResult>()

	constructor(params: {
		sessionId: string
		agentHttpUrl: string
		joinToken: string | null
		log: FastifyBaseLogger
		onFrame: (frame: SessionServerFrame) => void
		onClosedPermanently: (sessionId: string, stream: SessionStream) => void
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
		return this.closed
	}

	updateEpoch(epoch: string): void {
		if (this.epoch === null) {
			this.epoch = epoch
			return
		}
		if (this.epoch === epoch) {
			return
		}

		this.epoch = epoch
		this.lastSeq = 0
		this.attempt = 0

		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer)
			this.reconnectTimer = null
		}

		this.rejectPendingAcks(new AppError(502, 'internal_error', 'Worker session epoch changed'))
		if (this.rejectPendingConnect) {
			this.rejectPendingConnect(new AppError(502, 'internal_error', 'Worker session epoch changed'))
			this.rejectPendingConnect = null
		}
		this.connectPromise = null

		if (this.socket) {
			const old = this.socket
			this.socket = null
			old.removeAllListeners()
			old.on('error', () => undefined)
			old.terminate()
		}
	}

	ensureConnected(timeoutMs = 10_000): Promise<void> {
		if (this.closed) {
			return Promise.reject(new AppError(502, 'internal_error', 'Worker session stream closed'))
		}
		if (this.socket?.readyState === WebSocket.OPEN) {
			return Promise.resolve()
		}
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer)
			this.reconnectTimer = null
		}

		const connecting = this.connectPromise ?? this.openSocket()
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
				},
			)
		})
	}

	async sendCommand(frame: SessionClientFrame, timeoutMs = 10_000): Promise<void> {
		await this.ensureConnected(timeoutMs)

		const ws = this.socket
		if (!ws || ws.readyState !== WebSocket.OPEN) {
			throw new AppError(502, 'internal_error', 'Worker session stream is not open')
		}

		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pendingAcks.delete(frame.req_id)
				reject(new AppError(504, 'internal_error', `Worker command timed out: ${frame.type}`))
			}, timeoutMs)
			timer.unref()

			this.pendingAcks.set(frame.req_id, { resolve, reject, timer })

			try {
				ws.send(JSON.stringify(frame), (err) => {
					if (err) {
						const pending = this.pendingAcks.get(frame.req_id)
						if (pending) {
							clearTimeout(pending.timer)
							this.pendingAcks.delete(frame.req_id)
							pending.reject(new AppError(502, 'internal_error', `Worker command send failed: ${err.message}`))
						}
					}
				})
			} catch (err) {
				const pending = this.pendingAcks.get(frame.req_id)
				if (pending) {
					clearTimeout(pending.timer)
					this.pendingAcks.delete(frame.req_id)
				}
				reject(new AppError(502, 'internal_error', `Worker command send failed: ${(err as Error).message}`))
			}
		})
	}

	async sendCommandAndWaitResult(frame: SessionClientFrame, timeoutMs = 15_000): Promise<void> {
		await this.ensureConnected(timeoutMs)

		const ws = this.socket
		if (!ws || ws.readyState !== WebSocket.OPEN) {
			throw new AppError(502, 'internal_error', 'Worker session stream is not open')
		}

		await new Promise<void>((resolve, reject) => {
			let settled = false
			const finishResolve = () => {
				if (settled) return
				settled = true
				this.clearPending(frame.req_id)
				resolve()
			}
			const finishReject = (err: Error) => {
				if (settled) return
				settled = true
				this.clearPending(frame.req_id)
				reject(err)
			}

			const ackTimer = setTimeout(() => {
				finishReject(new AppError(504, 'internal_error', `Worker command timed out: ${frame.type}`))
			}, timeoutMs)
			ackTimer.unref()

			const resultTimer = setTimeout(() => {
				finishReject(new AppError(504, 'internal_error', `Worker command result timed out: ${frame.type}`))
			}, timeoutMs)
			resultTimer.unref()

			this.pendingAcks.set(frame.req_id, {
				resolve: () => {
					clearTimeout(ackTimer)
					this.pendingAcks.delete(frame.req_id)
				},
				reject: finishReject,
				timer: ackTimer,
			})
			this.pendingResults.set(frame.req_id, {
				resolve: finishResolve,
				reject: finishReject,
				timer: resultTimer,
			})

			try {
				ws.send(JSON.stringify(frame), (err) => {
					if (err) {
						finishReject(new AppError(502, 'internal_error', `Worker command send failed: ${err.message}`))
					}
				})
			} catch (err) {
				finishReject(new AppError(502, 'internal_error', `Worker command send failed: ${(err as Error).message}`))
			}
		})
	}

	private clearPending(reqId: string): void {
		const pendingAck = this.pendingAcks.get(reqId)
		if (pendingAck) {
			clearTimeout(pendingAck.timer)
			this.pendingAcks.delete(reqId)
		}
		const pendingResult = this.pendingResults.get(reqId)
		if (pendingResult) {
			clearTimeout(pendingResult.timer)
			this.pendingResults.delete(reqId)
		}
	}

	close(): void {
		this.closed = true
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer)
			this.reconnectTimer = null
		}
		this.rejectPendingAcks(new AppError(502, 'internal_error', 'Worker session stream closed'))
		if (this.rejectPendingConnect) {
			this.rejectPendingConnect(new AppError(502, 'internal_error', 'Worker session stream closed'))
			this.rejectPendingConnect = null
		}
		this.connectPromise = null

		if (this.socket) {
			const ws = this.socket
			this.socket = null
			if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
				ws.close(1000, 'client closing')
			}
		}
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
		this.socket = ws

		let settled = false
		const promise = new Promise<void>((resolve, reject) => {
			const finishResolve = () => {
				if (settled) {
					return
				}
				settled = true
				this.rejectPendingConnect = null
				if (this.connectPromise === promise) {
					this.connectPromise = null
				}
				resolve()
			}

			const finishReject = (err: Error) => {
				if (settled) {
					return
				}
				settled = true
				this.rejectPendingConnect = null
				if (this.connectPromise === promise) {
					this.connectPromise = null
				}
				reject(err)
			}

			this.rejectPendingConnect = finishReject

			ws.on('open', () => {
				if (this.socket !== ws) {
					return
				}
				this.attempt = 0
				this.log.info({ sessionId: this.sessionId, wsUrl }, 'connected to worker session stream')
				finishResolve()
			})

			ws.on('unexpected-response', (_req, res) => {
				res.resume()
				if (this.socket === ws) {
					this.socket = null
				}
				if (res.statusCode === 404) {
					this.closed = true
					this.onClosedPermanently(this.sessionId, this)
					finishReject(Errors.notFound('Worker session not running'))
				} else {
					finishReject(new AppError(502, 'internal_error', `Worker agent WS error (${res.statusCode ?? 'unknown'})`))
				}
				ws.removeAllListeners()
				ws.on('error', () => undefined)
				ws.terminate()
			})

			ws.on('message', (raw) => {
				if (this.socket !== ws) {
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
				if (this.socket !== ws) {
					return
				}
				this.log.warn({ err: err.message, sessionId: this.sessionId }, 'worker session stream error')
				finishReject(new AppError(502, 'internal_error', `Worker session stream error: ${err.message}`))
			})

			ws.on('close', (code) => {
				if (this.socket === ws) {
					this.socket = null
				}
				this.rejectPendingAcks(new AppError(502, 'internal_error', 'Worker session stream disconnected'))
				finishReject(new AppError(502, 'internal_error', `Worker session stream closed (${code})`))

				if (this.closed || code === 1000) {
					this.closed = true
					this.onClosedPermanently(this.sessionId, this)
					return
				}
				this.scheduleReconnect()
			})
		})

		this.connectPromise = promise
		return promise
	}

	private handleFrame(frame: SessionServerFrame): void {
		if (frame.type === 'ack') {
			const pending = this.pendingAcks.get(frame.req_id)
			if (!pending) {
				return
			}
			clearTimeout(pending.timer)
			this.pendingAcks.delete(frame.req_id)
			if (frame.ok) {
				pending.resolve()
			} else {
				pending.reject(new AppError(502, 'internal_error', frame.error ?? 'Worker command rejected'))
			}
			return
		}

		if (frame.type === 'event') {
			if (this.epoch === null) {
				this.epoch = frame.epoch
			} else if (this.epoch !== frame.epoch) {
				this.epoch = frame.epoch
				this.lastSeq = 0
			}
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
			const pending = this.pendingResults.get(frame.req_id)
			if (pending) {
				clearTimeout(pending.timer)
				this.pendingResults.delete(frame.req_id)
				if (frame.ok) {
					pending.resolve()
				} else {
					pending.reject(new AppError(502, 'internal_error', frame.error ?? 'Worker command failed'))
				}
			}
			this.onFrame(frame)
			return
		}

		if (frame.type === 'worker_exited') {
			this.closed = true
			this.rejectPendingAcks(new AppError(502, 'internal_error', 'Worker session exited'))
			this.onFrame(frame)
			this.onClosedPermanently(this.sessionId, this)
		}
	}

	private rejectPendingAcks(err: Error): void {
		for (const [reqId, pending] of this.pendingAcks) {
			clearTimeout(pending.timer)
			pending.reject(err)
			this.pendingAcks.delete(reqId)
		}
		for (const [reqId, pending] of this.pendingResults) {
			clearTimeout(pending.timer)
			pending.reject(err)
			this.pendingResults.delete(reqId)
		}
	}

	private scheduleReconnect(): void {
		if (this.closed || this.reconnectTimer) {
			return
		}
		const capMs = Math.min(1000 * 2 ** this.attempt, 15_000)
		this.attempt += 1
		const delayMs = 100 + Math.floor(Math.random() * capMs)
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null
			if (!this.closed) {
				this.openSocket().catch(() => undefined)
			}
		}, delayMs)
		this.reconnectTimer.unref()
	}
}

export class SessionStreamPool {
	private readonly agentHttpUrl: string
	private readonly joinToken: string | null
	private readonly log: FastifyBaseLogger
	private readonly onFrame: (frame: SessionServerFrame) => void
	private readonly streams = new Map<string, SessionStream>()

	constructor(
		agentHttpUrl: string,
		joinToken: string | null,
		log: FastifyBaseLogger,
		onFrame: (frame: SessionServerFrame) => void,
	) {
		this.agentHttpUrl = agentHttpUrl
		this.joinToken = joinToken
		this.log = log
		this.onFrame = onFrame
	}

	ensureConnected(sessionId: string, epoch?: string, timeoutMs?: number): Promise<void> {
		return this.getOrCreate(sessionId, epoch).ensureConnected(timeoutMs)
	}

	attachIfNeeded(sessionId: string, epoch: string): void {
		const existing = this.streams.get(sessionId)
		if (existing && !existing.isClosed) {
			existing.updateEpoch(epoch)
			return
		}
		this.getOrCreate(sessionId, epoch)
			.ensureConnected()
			.catch((err: unknown) => {
				this.log.warn({ err, sessionId }, 'failed to attach to running worker session')
			})
	}

	sendCommand(sessionId: string, frame: SessionClientFrame, timeoutMs?: number): Promise<void> {
		return this.getOrCreate(sessionId).sendCommand(frame, timeoutMs)
	}

	sendCommandAndWaitResult(sessionId: string, frame: SessionClientFrame, timeoutMs?: number): Promise<void> {
		return this.getOrCreate(sessionId).sendCommandAndWaitResult(frame, timeoutMs)
	}

	has(sessionId: string): boolean {
		const stream = this.streams.get(sessionId)
		return Boolean(stream && !stream.isClosed)
	}

	activeSessionIds(): string[] {
		return [...this.streams.keys()]
	}

	closeSession(sessionId: string): void {
		const stream = this.streams.get(sessionId)
		if (!stream) {
			return
		}
		this.streams.delete(sessionId)
		stream.close()
	}

	closeAll(): void {
		for (const stream of this.streams.values()) {
			stream.close()
		}
		this.streams.clear()
	}

	private getOrCreate(sessionId: string, epoch?: string): SessionStream {
		const existing = this.streams.get(sessionId)
		if (existing && !existing.isClosed) {
			if (epoch) {
				existing.updateEpoch(epoch)
			}
			return existing
		}

		const stream = new SessionStream({
			sessionId,
			agentHttpUrl: this.agentHttpUrl,
			joinToken: this.joinToken,
			log: this.log,
			onFrame: this.onFrame,
			onClosedPermanently: (id, target) => {
				if (this.streams.get(id) === target) {
					this.streams.delete(id)
				}
			},
			epoch,
		})
		this.streams.set(sessionId, stream)
		return stream
	}
}
