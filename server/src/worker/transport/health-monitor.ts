import type { FastifyBaseLogger } from 'fastify'
import type { SessionSummary } from '../../protocol/protocol.ts'
import type { AgentClient } from './client.ts'

const DEFAULT_STATUS_POLL_MS = 10_000
const DEFAULT_OFFLINE_THRESHOLD_MS = 30_000

/**
 * Worker Agent 健康巡检器。
 * - 默认每 10s 轮询 `/agent/status`，发现运行中会话后回调 `onSessionsDiscovered`。
 * - 从最近一次健康时刻起持续失联达到阈值（默认 30s）时，每次故障周期仅触发一次 `onAgentOffline`；
 *   恢复健康后自动复位，支持再次离线告警。
 */
export class AgentHealthMonitor {
	private readonly client: Pick<AgentClient, 'getStatus'>
	private readonly log: FastifyBaseLogger
	private readonly pollMs: number
	private readonly offlineThresholdMs: number
	private readonly onSessionsDiscovered: (sessions: SessionSummary[]) => void
	private readonly onAgentOffline: () => void
	private readonly now: () => number

	private pollTimer: NodeJS.Timeout | null = null
	private lastHealthyAt = 0
	private agentOffline = false
	private stopped = false

	constructor(params: {
		client: Pick<AgentClient, 'getStatus'>
		log: FastifyBaseLogger
		pollMs?: number
		offlineThresholdMs?: number
		onSessionsDiscovered: (sessions: SessionSummary[]) => void
		onAgentOffline: () => void
		now?: () => number
	}) {
		this.client = params.client
		this.log = params.log
		this.pollMs = params.pollMs ?? DEFAULT_STATUS_POLL_MS
		this.offlineThresholdMs = params.offlineThresholdMs ?? DEFAULT_OFFLINE_THRESHOLD_MS
		this.onSessionsDiscovered = params.onSessionsDiscovered
		this.onAgentOffline = params.onAgentOffline
		this.now = params.now ?? Date.now
	}

	/** 启动定时巡检并立即执行一次首轮探测。 */
	start(): void {
		this.stopped = false
		void this.pollOnce()
		this.pollTimer = setInterval(() => {
			void this.pollOnce()
		}, this.pollMs)
		this.pollTimer.unref()
	}

	/** 停止后续巡检，并令仍在途的探测响应被忽略。 */
	stop(): void {
		this.stopped = true
		if (this.pollTimer) {
			clearInterval(this.pollTimer)
			this.pollTimer = null
		}
	}

	/** 执行单次健康探测；`await` 返回后重新检查 `stopped` 防止停止后的竞态回调。 */
	async pollOnce(): Promise<void> {
		try {
			const status = await this.client.getStatus()
			// await 返回后复核 stopped，避免 stop() 之后仍触发回调
			if (this.stopped) {
				return
			}
			this.lastHealthyAt = this.now()
			this.agentOffline = false
			this.onSessionsDiscovered(status.sessions)
		} catch (err) {
			if (this.stopped) {
				return
			}
			this.log.warn({ err: (err as Error).message }, 'worker agent status poll failed')
			// 仅在曾健康过且本故障周期尚未告警时触发一次离线兜底，恢复健康后复位
			if (
				this.lastHealthyAt > 0 &&
				!this.agentOffline &&
				this.now() - this.lastHealthyAt >= this.offlineThresholdMs
			) {
				this.agentOffline = true
				this.onAgentOffline()
			}
		}
	}
}
