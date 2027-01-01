import type { FastifyBaseLogger } from 'fastify'
import { AppError } from '../lib/errors.ts'
import { newRequestId } from '../lib/id.ts'
import type {
	AgentSessionMessagesResponse,
	ApprovalPolicy,
	EffectivePermissionPreset,
	EnsureSessionResponse,
	MessageAttachment,
	PermissionPreset,
	RuntimeModelConfig,
	RuntimePermissionConfig,
	SandboxMode
} from '../protocol/protocol.ts'
import type { AppDb } from '../store/db.ts'
import {
	type PendingApprovalView,
	type SessionRuntime,
	UpstreamFrameHandler
} from './frame-handler.ts'
import { SessionEventRing } from './sse/ring.ts'
import { SseHub } from './sse/sse-hub.ts'
import { AgentClient } from './transport/client.ts'
import { AgentHealthMonitor } from './transport/health-monitor.ts'
import { SessionConnectionPool } from './transport/session-connection.ts'

/**
 * 控制面与 Worker Agent 交互的统一门面。
 * - 用单张 `runtimes` 表聚合每会话运行时状态（归属用户、事件环形缓冲、已应用模型）。
 * - 组合上游通信（`transport/`）、事件投射（`frame-handler.ts`）与下游广播（`sse/`）。
 * - 上游 WS 连接生命周期与浏览器 SSE 订阅完全解耦，切页/断网不中断后台执行。
 */
export class WorkerManager {
	readonly sse = new SseHub()

	private readonly client: AgentClient
	private readonly connections: SessionConnectionPool
	private readonly frameHandler: UpstreamFrameHandler
	private readonly healthMonitor: AgentHealthMonitor
	private readonly runtimes = new Map<string, SessionRuntime>()

	constructor(params: {
		agentUrl: string
		joinToken: string | null
		db: AppDb
		log: FastifyBaseLogger
		client?: AgentClient
		statusPollMs?: number
		offlineThresholdMs?: number
	}) {
		this.client = params.client ?? new AgentClient(params.agentUrl, params.joinToken)
		this.frameHandler = new UpstreamFrameHandler({
			db: params.db,
			sse: this.sse,
			log: params.log,
			getRuntime: (sessionId: string) => this.getOrCreateRuntime(sessionId)
		})
		this.connections = new SessionConnectionPool(
			params.agentUrl,
			params.joinToken,
			params.log,
			(frame) => {
				this.frameHandler.handleFrame(frame)
			}
		)
		this.healthMonitor = new AgentHealthMonitor({
			client: this.client,
			log: params.log,
			pollMs: params.statusPollMs,
			offlineThresholdMs: params.offlineThresholdMs,
			onSessionsDiscovered: (sessions) => {
				for (const s of sessions) {
					this.registerSessionOwner(s.session_id, s.user_id)
					// 跳过已处于 failed 态的历史会话，避免对死亡进程反复触发重连
					if (s.state !== 'failed') {
						this.connections.attachIfNeeded(s.session_id, s.epoch)
					}
				}
			},
			onAgentOffline: () => {
				this.frameHandler.handleAgentOffline(this.connections.activeSessionIds())
			}
		})
	}

	/** 启动 Agent 健康轮询与存量运行中会话的自动重挂。 */
	start(): void {
		this.healthMonitor.start()
	}

	/** 停止轮询并关闭所有上游 WS 与下游 SSE 连接。 */
	close(): void {
		this.healthMonitor.stop()
		this.connections.closeAll()
		this.sse.close()
	}

	/** 获取（或惰性创建）指定会话的事件环形缓冲，供 SSE 路由规划断点续传。 */
	getRing(sessionId: string): SessionEventRing {
		return this.getOrCreateRuntime(sessionId).ring
	}

	/** 登记会话与用户的归属映射，供用户级 `/api/events` 定向推送使用。 */
	registerSessionOwner(sessionId: string, userId: string): void {
		this.getOrCreateRuntime(sessionId).ownerUserId = userId
	}

	/** 返回指定会话当前挂起的人工审批列表（来自 Worker 实时事件与 snapshot 同步）。 */
	getPendingApprovals(sessionId: string): PendingApprovalView[] {
		const runtime = this.runtimes.get(sessionId)
		return runtime ? [...runtime.pendingApprovals.values()] : []
	}

	/** 同时向会话明细流与用户级流广播权限配置变更。 */
	notifySessionPermission(
		userId: string,
		sessionId: string,
		payload: {
			preset: PermissionPreset
			sandboxMode: SandboxMode
			approvalPolicy: ApprovalPolicy
			effectivePreset: EffectivePermissionPreset
		}
	): void {
		this.registerSessionOwner(sessionId, userId)
		this.sse.publishRaw(sessionId, 'permission_changed', {
			sessionId,
			...payload
		})
		this.sse.publishUser(userId, 'session_permission', {
			sessionId,
			...payload,
			updatedAt: new Date().toISOString()
		})
	}

	/**
	 * 尝试向仍在运行的 Worker 会话热更新权限配置，并记录已应用的 `(epoch, key)`。
	 * 若会话进程不存在（404）则静默忽略，待下次 `sendMessage` 拉起进程时生效。
	 */
	async syncLivePermission(
		sessionId: string,
		permissionConfig: RuntimePermissionConfig,
		permissionCacheKey: string
	): Promise<void> {
		try {
			await this.connections.sendCommandAndWaitResult(sessionId, {
				type: 'set_permission',
				req_id: newRequestId(),
				permission_config: permissionConfig
			})
			const runtime = this.getOrCreateRuntime(sessionId)
			if (runtime.ring.epoch) {
				runtime.appliedPermission = { epoch: runtime.ring.epoch, key: permissionCacheKey }
			}
		} catch (err) {
			if (err instanceof AppError && err.statusCode === 404) {
				return
			}
			throw err
		}
	}

	/** 将用户的人工审批决策下发给正在 `tool_call` 中挂起的 Worker 会话。 */
	async respondApproval(
		sessionId: string,
		approvalId: string,
		outcome: 'allowed-once' | 'rejected'
	): Promise<void> {
		await this.connections.sendCommandAndWaitResult(sessionId, {
			type: 'approval_response',
			req_id: newRequestId(),
			approval_id: approvalId,
			outcome
		})
	}

	/** 向用户级 SSE 推送会话状态变更（如 `sendMessage` 入队前的 `starting` 通知）。 */
	notifySessionStatus(
		userId: string,
		sessionId: string,
		status: string,
		extra?: { lastError?: string | null }
	): void {
		this.registerSessionOwner(sessionId, userId)
		this.sse.publishUserSessionStatus(userId, sessionId, {
			status,
			kind: 'status',
			...(extra?.lastError !== undefined ? { lastError: extra.lastError } : {})
		})
	}

	/** 同时向会话明细流与用户级流广播模型配置变更。 */
	notifySessionModel(
		userId: string,
		sessionId: string,
		payload: { modelId: string | null; model: string | null; thinking: string | null }
	): void {
		this.registerSessionOwner(sessionId, userId)
		this.sse.publishRaw(sessionId, 'model_changed', {
			sessionId,
			...payload
		})
		this.sse.publishUser(userId, 'session_model', {
			sessionId,
			...payload,
			updatedAt: new Date().toISOString()
		})
	}

	/**
	 * 尝试向仍在运行的 Worker 会话热更新模型配置，并记录已应用的 `(epoch, key)`。
	 * 若会话进程不存在（404）则静默忽略，待下次 `sendMessage` 拉起进程时生效。
	 */
	async syncLiveModel(
		sessionId: string,
		modelConfig: RuntimeModelConfig,
		modelCacheKey: string
	): Promise<void> {
		try {
			await this.connections.sendCommandAndWaitResult(sessionId, {
				type: 'set_model',
				req_id: newRequestId(),
				model_config: modelConfig
			})
			const runtime = this.getOrCreateRuntime(sessionId)
			if (runtime.ring.epoch) {
				runtime.appliedModel = { epoch: runtime.ring.epoch, key: modelCacheKey }
			}
		} catch (err) {
			// 会话当前未运行（404）属于正常情况，新模型配置会在下次 sendMessage 拉起进程时生效
			if (err instanceof AppError && err.statusCode === 404) {
				return
			}
			throw err
		}
	}

	/**
	 * 发送用户消息到 Worker 会话：
	 * 1. 通过 HTTP `ensureSession` 确保子进程就绪并获取 `epoch`；
	 * 2. 同步 Ring 的 `epoch` 并建立/复用上游 WS；
	 * 3. 若复用旧进程且模型缓存键变化，先等待 `set_model` 完成；
	 * 4. 下发 `prompt` 指令并等待 `ack`。
	 */
	async sendMessage(input: {
		sessionId: string
		userId: string
		workspaceId: string
		sessionFile?: string | null
		modelConfig?: RuntimeModelConfig
		modelCacheKey?: string
		permissionConfig?: RuntimePermissionConfig
		permissionCacheKey?: string
		text: string
		attachments?: MessageAttachment[]
		behavior?: 'new' | 'steer' | 'follow_up'
		clientMessageId?: string
	}): Promise<{ reqId: string; sessionFile: string; piSessionId: string }> {
		this.registerSessionOwner(input.sessionId, input.userId)
		const ensured = await this.client.ensureSession({
			req_id: newRequestId(),
			session_id: input.sessionId,
			user_id: input.userId,
			workspace_id: input.workspaceId,
			session_file: input.sessionFile ?? null,
			...(input.modelConfig ? { model_config: input.modelConfig } : {}),
			...(input.permissionConfig ? { permission_config: input.permissionConfig } : {})
		})

		// 先确保子进程就绪并拿到权威 epoch，再同步 Ring 并用该 epoch 建立/复用上游 WS
		this.getRing(input.sessionId).syncEpoch(ensured.epoch)
		await this.connections.ensureConnected(input.sessionId, ensured.epoch)
		// 必须在下发 prompt 前确认模型与权限切换完成，保证本轮执行使用最新配置
		await this.syncModelIfNeeded(input.sessionId, ensured, input.modelConfig, input.modelCacheKey)
		await this.syncPermissionIfNeeded(
			input.sessionId,
			ensured,
			input.permissionConfig,
			input.permissionCacheKey
		)

		const reqId = newRequestId()
		await this.connections.sendCommand(input.sessionId, {
			type: 'prompt',
			req_id: reqId,
			text: input.text,
			...(input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : {}),
			behavior: input.behavior,
			client_message_id: input.clientMessageId
		})

		return {
			reqId,
			sessionFile: ensured.session_file,
			piSessionId: ensured.pi_session_id
		}
	}

	/** 向 Agent 拉取指定会话的 JSONL 分页历史消息。 */
	getSessionMessages(params: {
		sessionId: string
		userId: string
		workspaceId: string
		sessionFile?: string | null
		limit?: number
		before?: string
	}): Promise<AgentSessionMessagesResponse> {
		return this.client.getSessionMessages(params)
	}

	/** 向运行中的 Worker 会话下发中止指令（等待 `ack`）。 */
	async abort(sessionId: string): Promise<void> {
		await this.connections.sendCommand(sessionId, {
			type: 'abort',
			req_id: newRequestId()
		})
	}

	private getOrCreateRuntime(sessionId: string): SessionRuntime {
		let runtime = this.runtimes.get(sessionId)
		if (!runtime) {
			runtime = {
				ownerUserId: null,
				ring: new SessionEventRing(),
				appliedModel: null,
				appliedPermission: null,
				pendingApprovals: new Map()
			}
			this.runtimes.set(sessionId, runtime)
		}
		return runtime
	}

	/**
	 * 仅在复用已有进程且 `(epoch, key)` 与本地记录不一致时补发 `set_permission`。
	 */
	private async syncPermissionIfNeeded(
		sessionId: string,
		ensured: EnsureSessionResponse,
		permissionConfig?: RuntimePermissionConfig,
		permissionCacheKey?: string
	): Promise<void> {
		if (!permissionConfig || !permissionCacheKey) {
			return
		}
		const runtime = this.getOrCreateRuntime(sessionId)
		const applied = runtime.appliedPermission
		if (
			ensured.reused &&
			(!applied || applied.epoch !== ensured.epoch || applied.key !== permissionCacheKey)
		) {
			await this.connections.sendCommandAndWaitResult(sessionId, {
				type: 'set_permission',
				req_id: newRequestId(),
				permission_config: permissionConfig
			})
		}
		runtime.appliedPermission = { epoch: ensured.epoch, key: permissionCacheKey }
	}

	/**
	 * 仅在复用已有进程（`ensured.reused === true`）且 `(epoch, key)` 与本地记录不一致时
	 * 补发 `set_model`；新建进程已通过 `ensureSession` 传入最新 `model_config`。
	 */
	private async syncModelIfNeeded(
		sessionId: string,
		ensured: EnsureSessionResponse,
		modelConfig?: RuntimeModelConfig,
		modelCacheKey?: string
	): Promise<void> {
		if (!modelConfig || !modelCacheKey) {
			return
		}
		const runtime = this.getOrCreateRuntime(sessionId)
		const applied = runtime.appliedModel
		// 新建进程已在 ensureSession 中携带最新 model_config，仅在复用旧进程且缓存键变化时补发 set_model
		if (
			ensured.reused &&
			(!applied || applied.epoch !== ensured.epoch || applied.key !== modelCacheKey)
		) {
			await this.connections.sendCommandAndWaitResult(sessionId, {
				type: 'set_model',
				req_id: newRequestId(),
				model_config: modelConfig
			})
		}
		runtime.appliedModel = { epoch: ensured.epoch, key: modelCacheKey }
	}
}
