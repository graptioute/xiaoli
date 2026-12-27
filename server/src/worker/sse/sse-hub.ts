import type {ServerResponse} from 'node:http'
import type {UpstreamEvent} from '../../protocol/protocol.ts'


const HEARTBEAT_MS = 15_000

export type UserSessionStatusPayload = {
	status: string
	kind: 'status' | 'done' | 'error' | 'worker_exited' | 'agent_offline'
	aborted?: boolean
	lastError?: string | null
	seq?: number
	epoch?: string
}

/** 格式化单条标准 SSE 帧（可选 `id:` 供浏览器 `Last-Event-ID` 断点续传）。 */
export function formatSse(event: string, data: unknown, id?: number): string {
	const lines: string[] = []
	if (id !== undefined) {
		lines.push(`id: ${id}`)
	}

	lines.push(`event: ${event}`)
	lines.push(`data: ${JSON.stringify(data)}`)

	return lines.join('\n') + '\n\n'
}

/**
 * 将上游事件帧序列化为 SSE 文本。
 * 作为实时广播（`SseHub.publishEvent`）与断点回放（`sessions.routes.ts`）的唯一信封来源。
 */
export function formatEventSse(frame: UpstreamEvent): string {
	return formatSse(
		frame.kind,
		{
			sessionId: frame.session_id,
			epoch: frame.epoch,
			seq: frame.seq,
			kind: frame.kind,
			payload: frame.payload,
		},
		frame.seq,
	)
}

/** 按业务键（`sessionId` 或 `userId`）管理 SSE 响应集合的内部容器，自动回收空集合与断开的连接。 */
class SseChannelMap {
	private readonly channels = new Map<string, Set<ServerResponse>>()

	subscribe(key: string, res: ServerResponse): () => void {
		let set = this.channels.get(key)
		if (!set) {
			set = new Set()
			this.channels.set(key, set)
		}

		set.add(res)

		return () => {
			this.remove(key, res, set)
		}
	}

	broadcast(key: string, chunk: string): void {
		const set = this.channels.get(key)
		if (!set) {
			return
		}

		for (const res of set) {
			this.safeWrite(key, res, chunk, set)
		}
	}

	broadcastAll(chunk: string): void {
		for (const [key, set] of this.channels) {
			for (const res of set) {
				this.safeWrite(key, res, chunk, set)
			}
		}
	}

	closeAll(): void {
		for (const set of this.channels.values()) {
			for (const res of set) {
				res.end()
			}
		}
		this.channels.clear()
	}

	private remove(key: string, res: ServerResponse, set: Set<ServerResponse>): void {
		set.delete(res)
		if (set.size === 0) {
			this.channels.delete(key)
		}
	}

	private safeWrite(
		key: string,
		res: ServerResponse,
		chunk: string,
		set: Set<ServerResponse>,
	): void {
		// 单个断开/写入失败的连接立即摘除，不影响同频道其他订阅者继续接收
		if (res.writableEnded || res.destroyed) {
			this.remove(key, res, set)
			return
		}

		try {
			res.write(chunk)
		} catch {
			this.remove(key, res, set)
		}
	}
}

/**
 * 控制面双通道 SSE 广播中心：
 * - `sessionChannels`：按 `sessionId` 推送高频会话明细流（`/api/sessions/:id/events`）；
 * - `userChannels`：按 `userId` 推送轻量生命周期流（`/api/events`）。
 * 统一以 15s 间隔向所有订阅者发送 `heartbeat`。
 */
export class SseHub {
	private readonly sessionChannels = new SseChannelMap()
	private readonly userChannels = new SseChannelMap()
	private readonly heartbeatTimer: NodeJS.Timeout

	constructor() {
		this.heartbeatTimer = setInterval(() => {
			const chunk = formatSse('heartbeat', { at: new Date().toISOString() })
			this.sessionChannels.broadcastAll(chunk)
			this.userChannels.broadcastAll(chunk)
		}, HEARTBEAT_MS)
		this.heartbeatTimer.unref()
	}

	subscribe(sessionId: string, res: ServerResponse): () => void {
		return this.sessionChannels.subscribe(sessionId, res)
	}

	subscribeUser(userId: string, res: ServerResponse): () => void {
		return this.userChannels.subscribe(userId, res)
	}

	publishEvent(frame: UpstreamEvent): void {
		this.sessionChannels.broadcast(frame.session_id, formatEventSse(frame))
	}

	publishRaw(sessionId: string, event: string, payload: unknown): void {
		this.sessionChannels.broadcast(sessionId, formatSse(event, payload))
	}

	publishUser(userId: string, event: string, payload: unknown): void {
		this.userChannels.broadcast(userId, formatSse(event, payload))
	}

	/** 向用户级 SSE 推送标准化的 `session_status` 生命周期事件。 */
	publishUserSessionStatus(
		userId: string,
		sessionId: string,
		payload: UserSessionStatusPayload,
	): void {
		this.publishUser(userId, 'session_status', {
			sessionId,
			...payload,
			updatedAt: new Date().toISOString(),
		})
	}

	close(): void {
		clearInterval(this.heartbeatTimer)
		this.sessionChannels.closeAll()
		this.userChannels.closeAll()
	}
}
