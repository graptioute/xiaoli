import type { WebSocket } from 'ws'
import { AppError } from '../../lib/errors.ts'
import type { SessionClientFrame } from '../../protocol/protocol.ts'

type PendingEntry = {
	resolve: () => void
	reject: (err: Error) => void
	timer?: NodeJS.Timeout
}

/**
 * 上行 WS 下行指令（`prompt` / `abort` / `set_model` 等）的挂起追踪器。
 * - `ack` 表追踪“Agent 已接收转发”确认；
 * - `result` 表追踪“Session Worker 执行完成”终态回执。
 * 断线、切 `epoch` 或连接关闭时统一由 `rejectAll` 批量清理并拒绝所有挂起调用。
 */
export class PendingCommandTracker {
	private readonly pendingAcks = new Map<string, PendingEntry>()
	private readonly pendingResults = new Map<string, PendingEntry>()

	/** 发送指令并仅等待 `ack`（适用于 `prompt` / `abort` 等流式异步指令）。 */
	sendAndWaitAck(ws: WebSocket, frame: SessionClientFrame, timeoutMs: number): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pendingAcks.delete(frame.req_id)
				reject(new AppError(504, 'internal_error', `Worker command timed out: ${frame.type}`))
			}, timeoutMs)
			timer.unref()

			// 先登记挂起条目再写入 socket，保证同步发送报错或极快返回的 ack 都能命中
			this.pendingAcks.set(frame.req_id, { resolve, reject, timer })

			this.writeFrame(ws, frame, (err) => {
				const pending = this.takeEntry(this.pendingAcks, frame.req_id)
				if (pending) {
					pending.reject(err)
				}
			})
		})
	}

	/**
	 * 发送指令并等待最终 `result`（适用于 `set_model` 等需同步确认生效的控制指令）。
	 * 使用单个总超时定时器同时覆盖 `ack` 与 `result` 两个阶段；
	 * 若 `ack` 返回 `ok: false`，立即提前失败并清理 `result` 条目。
	 */
	sendAndWaitResult(ws: WebSocket, frame: SessionClientFrame, timeoutMs: number): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			let settled = false
			const finishResolve = () => {
				if (settled) {
					return
				}
				settled = true
				this.clearReq(frame.req_id)
				resolve()
			}
			const finishReject = (err: Error) => {
				if (settled) {
					return
				}
				settled = true
				this.clearReq(frame.req_id)
				reject(err)
			}

			// 单个总超时同时覆盖 ack 与 result 阶段；ack 成功无动作，ack 失败则立即拒绝并清理两张表
			const timer = setTimeout(() => {
				finishReject(new AppError(504, 'internal_error', `Worker command result timed out: ${frame.type}`))
			}, timeoutMs)
			timer.unref()

			this.pendingAcks.set(frame.req_id, {
				resolve: () => undefined,
				reject: finishReject
			})
			this.pendingResults.set(frame.req_id, {
				resolve: finishResolve,
				reject: finishReject,
				timer
			})

			this.writeFrame(ws, frame, finishReject)
		})
	}

	/** 处理服务端返回的 `ack` 帧，只负责消费 `pendingAcks` 条目。 */
	handleAck(reqId: string, ok: boolean, error?: string): void {
		const pending = this.takeEntry(this.pendingAcks, reqId)
		if (!pending) {
			return
		}
		if (ok) {
			pending.resolve()
		} else {
			pending.reject(new AppError(502, 'internal_error', error ?? 'Worker command rejected'))
		}
	}

	/** 处理服务端返回的 `result` 帧，只负责消费 `pendingResults` 条目。 */
	handleResult(reqId: string, ok: boolean, error?: string): void {
		const pending = this.takeEntry(this.pendingResults, reqId)
		if (!pending) {
			return
		}
		if (ok) {
			pending.resolve()
		} else {
			pending.reject(new AppError(502, 'internal_error', error ?? 'Worker command failed'))
		}
	}

	/** 清空并拒绝所有挂起命令（先清空 Map 再回调 reject，防止重入修改）。 */
	rejectAll(err: Error): void {
		// 先快照并清空两张 Map 再回调 reject，防止回调重入修改正在遍历的集合
		const ackEntries = [...this.pendingAcks.values()]
		this.pendingAcks.clear()
		const resultEntries = [...this.pendingResults.values()]
		this.pendingResults.clear()

		for (const pending of ackEntries) {
			if (pending.timer) {
				clearTimeout(pending.timer)
			}
			pending.reject(err)
		}
		for (const pending of resultEntries) {
			if (pending.timer) {
				clearTimeout(pending.timer)
			}
			pending.reject(err)
		}
	}

	private writeFrame(
		ws: WebSocket,
		frame: SessionClientFrame,
		onError: (err: Error) => void
	): void {
		try {
			ws.send(JSON.stringify(frame), (err) => {
				if (err) {
					onError(new AppError(502, 'internal_error', `Worker command send failed: ${err.message}`))
				}
			})
		} catch (err) {
			onError(new AppError(502, 'internal_error', `Worker command send failed: ${(err as Error).message}`))
		}
	}

	private clearReq(reqId: string): void {
		this.takeEntry(this.pendingAcks, reqId)
		this.takeEntry(this.pendingResults, reqId)
	}

	private takeEntry(map: Map<string, PendingEntry>, reqId: string): PendingEntry | undefined {
		const pending = map.get(reqId)
		if (!pending) {
			return undefined
		}
		if (pending.timer) {
			clearTimeout(pending.timer)
		}
		map.delete(reqId)
		return pending
	}
}
