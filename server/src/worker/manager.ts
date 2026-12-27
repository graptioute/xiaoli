import {SseHub} from './sse-hub.ts'
import {AgentClient} from './client.ts'
import type {
	AgentSessionMessagesResponse,
	RuntimeModelConfig,
	SessionServerFrame,
	UpstreamEvent,
} from '../protocol/protocol.ts'
import {SessionStreamPool} from './events-stream.ts'
import type {AppDb} from '../store/db.ts'
import type {FastifyBaseLogger} from 'fastify'
import {SessionEventRing} from './ring.ts'
import {AppError} from '../lib/errors.ts'
import {uuidv7} from '../lib/id.ts'
import {updateSessionStatus} from '../store/repositories/sessions.repo.ts'

const DEFAULT_STATUS_POLL_MS = 10_000
const DEFAULT_OFFLINE_THRESHOLD_MS = 30_000

export class WorkerManager {
	readonly sse = new SseHub()
	private readonly client: AgentClient
	private readonly streams: SessionStreamPool
	private readonly db: AppDb
	private readonly log: FastifyBaseLogger
	private readonly rings = new Map<string, SessionEventRing>()
	private readonly sessionOwners = new Map<string, string>()
	private readonly appliedModelKeys = new Map<string, { epoch: string, key: string }>()
	private readonly statusPollMs: number
	private readonly offlineThresholdMs: number

	private pollTimer: NodeJS.Timeout | null = null
	private lastHealthyAt = 0
	private agentOffline = false

	constructor(params: {
		agentUrl: string,
		joinToken: string | null,
		db: AppDb,
		log: FastifyBaseLogger,
		statusPollMs?: number,
		offlineThresholdMs?: number,
	}) {
		this.db = params.db
		this.log = params.log
		this.statusPollMs = params.statusPollMs ?? DEFAULT_STATUS_POLL_MS
		this.offlineThresholdMs = params.offlineThresholdMs ?? DEFAULT_OFFLINE_THRESHOLD_MS
		this.client = new AgentClient(params.agentUrl, params.joinToken)
		this.streams = new SessionStreamPool(params.agentUrl, params.joinToken, params.log, (frame) => {
			this.handleSessionFrame(frame)
		})
	}

	start(): void {
		void this.pollAgentStatus()
		this.pollTimer = setInterval(() => {
			void this.pollAgentStatus()
		}, this.statusPollMs)
		this.pollTimer.unref()
	}

	close(): void {
		if (this.pollTimer) {
			clearInterval(this.pollTimer)
			this.pollTimer = null
		}
		this.streams.closeAll()
		this.sse.close()
	}

	getRing(sessionId: string): SessionEventRing {
		let ring = this.rings.get(sessionId)
		if (!ring) {
			ring = new SessionEventRing()
			this.rings.set(sessionId, ring)
		}

		return ring
	}

	registerSessionOwner(sessionId: string, userId: string): void {
		this.sessionOwners.set(sessionId, userId)
	}

	notifySessionStatus(
		userId: string,
		sessionId: string,
		status: string,
		extra?: { lastError?: string | null },
	): void {
		this.registerSessionOwner(sessionId, userId)
		this.sse.publishUser(userId, 'session_status', {
			sessionId,
			status,
			kind: 'status',
			...(extra?.lastError !== undefined ? { lastError: extra.lastError } : {}),
			updatedAt: new Date().toISOString(),
		})
	}

	notifySessionModel(
		userId: string,
		sessionId: string,
		payload: { modelId: string | null, model: string | null, thinking: string | null },
	): void {
		this.registerSessionOwner(sessionId, userId)
		this.sse.publishRaw(sessionId, 'model_changed', {
			sessionId,
			...payload,
		})
		this.sse.publishUser(userId, 'session_model', {
			sessionId,
			...payload,
			updatedAt: new Date().toISOString(),
		})
	}

	async syncLiveModel(
		sessionId: string,
		modelConfig: RuntimeModelConfig,
		modelCacheKey: string,
	): Promise<boolean> {
		try {
			await this.streams.sendCommandAndWaitResult(sessionId, {
				type: 'set_model',
				req_id: uuidv7(),
				model_config: modelConfig,
			})
			const epoch = this.getRing(sessionId).epoch
			if (epoch) {
				this.appliedModelKeys.set(sessionId, { epoch, key: modelCacheKey })
			}
			return true
		} catch (err) {
			if (err instanceof AppError && err.statusCode === 404) {
				return false
			}
			throw err
		}
	}

	async sendMessage(input: {
		sessionId: string,
		userId: string,
		workspaceId: string,
		sessionFile?: string | null,
		modelConfig?: RuntimeModelConfig,
		modelCacheKey?: string,
		text: string,
		behaviour?: 'new' | 'steer' | 'follow_up',
		clientMessageId?: string
	}): Promise<{ reqId: string, sessionFile: string, piSessionId: string }> {
		this.registerSessionOwner(input.sessionId, input.userId)
		const ensured = await this.client.ensureSession({
			req_id: uuidv7(),
			session_id: input.sessionId,
			user_id: input.userId,
			workspace_id: input.workspaceId,
			session_file: input.sessionFile ?? null,
			...(input.modelConfig ? { model_config: input.modelConfig } : {}),
		})

		this.getRing(input.sessionId).syncEpoch(ensured.epoch)
		await this.streams.ensureConnected(input.sessionId, ensured.epoch)

		if (input.modelConfig && input.modelCacheKey) {
			const applied = this.appliedModelKeys.get(input.sessionId)
			if (ensured.reused && (!applied || applied.epoch !== ensured.epoch || applied.key !== input.modelCacheKey)) {
				await this.streams.sendCommandAndWaitResult(input.sessionId, {
					type: 'set_model',
					req_id: uuidv7(),
					model_config: input.modelConfig,
				})
			}
			this.appliedModelKeys.set(input.sessionId, { epoch: ensured.epoch, key: input.modelCacheKey })
		}

		const reqId = uuidv7()
		await this.streams.sendCommand(input.sessionId, {
			type: 'prompt',
			req_id: reqId,
			text: input.text,
			behavior: input.behaviour,
			client_message_id: input.clientMessageId
		})

		return {
			reqId,
			sessionFile: ensured.session_file,
			piSessionId: ensured.pi_session_id,
		}
	}

	getSessionMessages(params: {
		sessionId: string,
		userId: string,
		workspaceId: string,
		sessionFile?: string | null,
		limit?: number,
		before?: string
	}): Promise<AgentSessionMessagesResponse> {
		return this.client.getSessionMessages(params)
	}

	async abort(sessionId: string): Promise<void> {
		await this.streams.sendCommand(sessionId, {
			type: 'abort',
			req_id: uuidv7()
		})
	}

	async shutdown(sessionId: string) {
		await this.client.shutdownSession(sessionId).catch(() => undefined)
		this.streams.closeSession(sessionId)
		this.rings.delete(sessionId)
		this.sessionOwners.delete(sessionId)
		this.appliedModelKeys.delete(sessionId)
	}

	private publishUserSessionStatus(
		sessionId: string,
		payload: {
			status: string,
			kind: 'status' | 'done' | 'error' | 'worker_exited' | 'agent_offline',
			aborted?: boolean,
			lastError?: string | null,
			seq?: number,
			epoch?: string,
		},
	): void {
		const userId = this.sessionOwners.get(sessionId)
		if (!userId) {
			return
		}
		this.sse.publishUser(userId, 'session_status', {
			sessionId,
			...payload,
			updatedAt: new Date().toISOString(),
		})
	}

	private publishUserSessionTitle(
		sessionId: string,
		payload: { title: string, seq?: number, epoch?: string },
	): void {
		const userId = this.sessionOwners.get(sessionId)
		if (!userId) {
			return
		}
		this.sse.publishUser(userId, 'session_title', {
			sessionId,
			...payload,
			updatedAt: new Date().toISOString(),
		})
	}

	private async pollAgentStatus(): Promise<void> {
		try {
			const status = await this.client.getStatus()
			this.lastHealthyAt = Date.now()
			this.agentOffline = false

			for (const s of status.sessions) {
				this.registerSessionOwner(s.session_id, s.user_id)
				if (s.state !== 'failed') {
					this.streams.attachIfNeeded(s.session_id, s.epoch)
				}
			}
		} catch (err) {
			this.log.warn({ err: (err as Error).message }, 'worker agent status poll failed')
			if (
				this.lastHealthyAt > 0 &&
				!this.agentOffline &&
				Date.now() - this.lastHealthyAt >= this.offlineThresholdMs
			) {
				this.agentOffline = true
				for (const sid of this.streams.activeSessionIds()) {
					void updateSessionStatus(this.db, sid, 'interrupted', {
						lastError: 'worker agent unreachable'
					}).catch((dbErr) => {
						this.log.error({ err: dbErr, sessionId: sid }, 'failed to mark session interrupted on agent offline')
					})
					this.sse.publishRaw(sid, 'status', {
						sessionId: sid,
						state: 'interrupted',
					})
					this.publishUserSessionStatus(sid, {
						status: 'interrupted',
						kind: 'agent_offline',
						lastError: 'worker agent unreachable',
					})
				}
			}
		}
	}

	private handleSessionFrame(frame: SessionServerFrame): void {
		if (frame.type === 'event') {
			this.onSessionEvent(frame)
			return
		}

		if (frame.type === 'session_snapshot') {
			this.registerSessionOwner(frame.session_id, frame.summary.user_id)
			this.getRing(frame.session_id).syncEpoch(frame.epoch, frame.latest_seq)
			return
		}

		if (frame.type === 'result') {
			if (!frame.ok) {
				this.log.warn({
					sessionId: frame.session_id,
					reqId: frame.req_id,
					error: frame.error
				}, 'worker command result failed')
			}
			return
		}

		if (frame.type === 'worker_exited') {
			this.appliedModelKeys.delete(frame.session_id)
			const nextStatus = frame.exit_code === 0 ? 'idle' : 'interrupted'
			const lastError =
				frame.exit_code === 0
					? null
					: `worker exited (${frame.exit_code ?? frame.signal ?? 'unknown'})`
			void updateSessionStatus(this.db, frame.session_id, nextStatus, {
				lastError
			}).catch(err => {
				this.log.error({ err }, 'failed to sync worker_exited status')
			})

			this.sse.publishRaw(frame.session_id, 'status', {
				sessionId: frame.session_id,
				state: nextStatus,
			})
			this.publishUserSessionStatus(frame.session_id, {
				status: nextStatus,
				kind: 'worker_exited',
				lastError,
			})
		}
	}

	private onSessionEvent(frame: UpstreamEvent): void {
		this.getRing(frame.session_id).push(frame)
		this.sse.publishEvent(frame)

		if (frame.kind === 'status') {
			void updateSessionStatus(this.db, frame.session_id, 'running', {
				lastRunAt: new Date()
			}).catch(err => {
				this.log.error({ err }, 'failed, to mark session running')
			})
			this.publishUserSessionStatus(frame.session_id, {
				status: 'running',
				kind: 'status',
				seq: frame.seq,
				epoch: frame.epoch,
			})
		} else if (frame.kind === 'done') {
			const aborted = Boolean((frame.payload as { aborted?: boolean } | null)?.aborted)
			void updateSessionStatus(this.db, frame.session_id, 'idle', { lastError: null })
				.catch((err) => {
					this.log.error({ err }, 'failed to mark session idle')
				})
			this.publishUserSessionStatus(frame.session_id, {
				status: 'idle',
				kind: 'done',
				aborted,
				lastError: null,
				seq: frame.seq,
				epoch: frame.epoch,
			})
		} else if (frame.kind === 'error') {
			const msg = (frame.payload as { message?: string } | null)?.message ?? 'unknown error'
			void updateSessionStatus(this.db, frame.session_id, 'failed', { lastError: msg })
				.catch(err => {
					this.log.error({ err }, 'failed to mark session failed')
				})
			this.publishUserSessionStatus(frame.session_id, {
				status: 'failed',
				kind: 'error',
				lastError: msg,
				seq: frame.seq,
				epoch: frame.epoch,
			})
		} else if (frame.kind === 'title') {
			const title = (frame.payload as { title?: string } | null)?.title
			if (typeof title === 'string' && title.length > 0) {
				this.publishUserSessionTitle(frame.session_id, {
					title,
					seq: frame.seq,
					epoch: frame.epoch,
				})
			}
		}
	}
}
