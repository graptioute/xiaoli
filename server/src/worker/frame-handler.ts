import type {FastifyBaseLogger} from 'fastify'
import type {SessionServerFrame, UpstreamEvent} from '../protocol/protocol.ts'
import type {AppDb} from '../store/db.ts'
import {updateSessionStatus} from '../store/repositories/sessions.repo.ts'
import type {SessionEventRing} from './sse/ring.ts'
import type {SseHub, UserSessionStatusPayload} from './sse/sse-hub.ts'

/** 单个会话在控制面内存中的聚合运行态（由 `WorkerManager.runtimes` 单表持有）。 */
export type SessionRuntime = {
	/** 会话归属用户 ID，用于用户级 `/api/events` 定向投递。 */
	ownerUserId: string | null
	/** 下游 SSE 断点续传环形缓冲。 */
	ring: SessionEventRing
	/** 当前 Worker 进程最近一次确认生效的模型缓存键（按 epoch 隔离）。 */
	appliedModel: { epoch: string; key: string } | null
}

function readAbortedFlag(payload: unknown): boolean {
	if (typeof payload !== 'object' || payload === null) {
		return false
	}
	return Boolean((payload as { aborted?: unknown }).aborted)
}

function readErrorMessage(payload: unknown): string {
	if (typeof payload !== 'object' || payload === null) {
		return 'unknown error'
	}
	const message = (payload as { message?: unknown }).message
	return typeof message === 'string' ? message : 'unknown error'
}

function readTitle(payload: unknown): string | null {
	if (typeof payload !== 'object' || payload === null) {
		return null
	}
	const title = (payload as { title?: unknown }).title
	return typeof title === 'string' && title.length > 0 ? title : null
}

/**
 * 上游帧投射器：将 Worker Agent 推送的帧同步写入 Ring、MySQL 与双通道 SSE。
 * 只依赖抽象的 `getRuntime` 读取运行态，不直接耦合连接池或 HTTP 客户端。
 */
export class UpstreamFrameHandler {
	private readonly db: AppDb
	private readonly sse: SseHub
	private readonly log: FastifyBaseLogger
	private readonly getRuntime: (sessionId: string) => SessionRuntime

	constructor(params: {
		db: AppDb
		sse: SseHub
		log: FastifyBaseLogger
		getRuntime: (sessionId: string) => SessionRuntime
	}) {
		this.db = params.db
		this.sse = params.sse
		this.log = params.log
		this.getRuntime = params.getRuntime
	}

	/**
	 * 分发来自 `SessionConnectionPool` 的上游服务端帧：
	 * - `event`：入 Ring、广播明细 SSE，并按关键生命周期事件落库与推用户级 SSE。
	 * - `session_snapshot`：登记会话归属并用 `applySnapshot` 对齐断档基准（即使同 epoch）。
	 * - `result`：对仅等待 `ack` 的命令（如 `prompt` / `abort`）保留失败告警日志。
	 * - `worker_exited`：清理模型缓存并按退出码同步为 `idle` 或 `interrupted`。
	 */
	handleFrame(frame: SessionServerFrame): void {
		if (frame.type === 'event') {
			this.handleEvent(frame)
			return
		}

		if (frame.type === 'session_snapshot') {
			const runtime = this.getRuntime(frame.session_id)
			runtime.ownerUserId = frame.summary.user_id
			// 用快照的 (epoch, latest_seq) 强制对齐断档基准，避免同 epoch 重启复用时误判可续传
			runtime.ring.applySnapshot(frame.epoch, frame.latest_seq)
			return
		}

		if (frame.type === 'result') {
			// prompt / abort 等指令只等待 ack，若后续收到异步 result 失败则在这里保留告警日志
			if (!frame.ok) {
				this.log.warn(
					{
						sessionId: frame.session_id,
						reqId: frame.req_id,
						error: frame.error,
					},
					'worker command result failed',
				)
			}
			return
		}

		if (frame.type === 'worker_exited') {
			this.handleWorkerExited(frame)
		}
	}

	/** 当 Agent 判定离线时，将所有受影响的活跃会话标记为 `interrupted` 并广播中断状态。 */
	handleAgentOffline(sessionIds: string[]): void {
		for (const sid of sessionIds) {
			this.persistStatus(
				sid,
				'interrupted',
				{ lastError: 'worker agent unreachable' },
				'failed to mark session interrupted on agent offline',
			)
			this.sse.publishRaw(sid, 'status', {
				sessionId: sid,
				state: 'interrupted',
			})
			this.publishStatusToOwner(sid, {
				status: 'interrupted',
				kind: 'agent_offline',
				lastError: 'worker agent unreachable',
			})
		}
	}

	private handleEvent(frame: UpstreamEvent): void {
		// 先入 Ring 再广播 SSE，保证并发新接入的 SSE 客户端不会在两步之间漏掉该帧
		this.getRuntime(frame.session_id).ring.push(frame)
		this.sse.publishEvent(frame)

		if (frame.kind === 'status') {
			this.persistStatus(
				frame.session_id,
				'running',
				{ lastRunAt: new Date() },
				'failed to mark session running',
			)
			this.publishStatusToOwner(frame.session_id, {
				status: 'running',
				kind: 'status',
				seq: frame.seq,
				epoch: frame.epoch,
			})
			return
		}

		if (frame.kind === 'done') {
			const aborted = readAbortedFlag(frame.payload)
			this.persistStatus(
				frame.session_id,
				'idle',
				{ lastError: null },
				'failed to mark session idle',
			)
			this.publishStatusToOwner(frame.session_id, {
				status: 'idle',
				kind: 'done',
				aborted,
				lastError: null,
				seq: frame.seq,
				epoch: frame.epoch,
			})
			return
		}

		if (frame.kind === 'error') {
			const msg = readErrorMessage(frame.payload)
			this.persistStatus(
				frame.session_id,
				'failed',
				{ lastError: msg },
				'failed to mark session failed',
			)
			this.publishStatusToOwner(frame.session_id, {
				status: 'failed',
				kind: 'error',
				lastError: msg,
				seq: frame.seq,
				epoch: frame.epoch,
			})
			return
		}

		if (frame.kind === 'title') {
			const title = readTitle(frame.payload)
			if (title) {
				this.publishTitleToOwner(frame.session_id, {
					title,
					seq: frame.seq,
					epoch: frame.epoch,
				})
			}
		}
	}

	/** 进程退出时清除模型缓存键；退出码为 0 视为正常 `idle`，其余视为异常 `interrupted`。 */
	private handleWorkerExited(
		frame: Extract<SessionServerFrame, { type: 'worker_exited' }>,
	): void {
		// 进程已退出，清空模型缓存键以便下次重启后重新校验
		this.getRuntime(frame.session_id).appliedModel = null
		// exit_code === 0 视作正常空闲回收，非 0 或信号终止统一标为 interrupted
		const nextStatus = frame.exit_code === 0 ? 'idle' : 'interrupted'
		const lastError =
			frame.exit_code === 0
				? null
				: `worker exited (${frame.exit_code ?? frame.signal ?? 'unknown'})`

		this.persistStatus(
			frame.session_id,
			nextStatus,
			{ lastError },
			'failed to sync worker_exited status',
		)
		this.sse.publishRaw(frame.session_id, 'status', {
			sessionId: frame.session_id,
			state: nextStatus,
		})
		this.publishStatusToOwner(frame.session_id, {
			status: nextStatus,
			kind: 'worker_exited',
			lastError,
		})
	}

	/** 异步落库会话状态，失败仅记录错误日志不阻塞事件流分发。 */
	private persistStatus(
		sessionId: string,
		status: Parameters<typeof updateSessionStatus>[2],
		extra: Parameters<typeof updateSessionStatus>[3],
		errorLogMessage: string,
	): void {
		void updateSessionStatus(this.db, sessionId, status, extra).catch((err) => {
			this.log.error({ err, sessionId }, errorLogMessage)
		})
	}

	private publishStatusToOwner(
		sessionId: string,
		payload: UserSessionStatusPayload,
	): void {
		const userId = this.getRuntime(sessionId).ownerUserId
		if (!userId) {
			return
		}
		this.sse.publishUserSessionStatus(userId, sessionId, payload)
	}

	private publishTitleToOwner(
		sessionId: string,
		payload: { title: string; seq?: number; epoch?: string },
	): void {
		const userId = this.getRuntime(sessionId).ownerUserId
		if (!userId) {
			return
		}
		this.sse.publishUser(userId, 'session_title', {
			sessionId,
			...payload,
			updatedAt: new Date().toISOString(),
		})
	}
}
