/**
 * 按 `sessionId` 分组的 rAF 批处理增量缓冲。
 *
 * 纯调度工具，不感知消息结构：同一帧内相邻且 `kind` 相同的 chunk 会自动合并，
 * 切换 `kind` 时按原始顺序保留，下一帧统一回调 `onFlush`。
 */
import type { DeltaChunk, DeltaKind } from '../types.ts'

export type DeltaScheduler = {
	requestFrame: (cb: () => void) => number
	cancelFrame: (handle: number) => void
}

type DeltaBuffer = {
	/** 追加一条增量 chunk 到指定会话的待刷出队列 */
	push: (sessionId: string, kind: DeltaKind, text: string) => void
	/** 立即刷出指定会话的缓冲增量 */
	flushSession: (sessionId: string) => void
	/** 取消挂起的 rAF 并立即刷出全部会话的缓冲增量 */
	flushAll: () => void
	/** 取消挂起的 rAF 并丢弃全部未刷出增量 */
	clear: () => void
}

function getDefaultScheduler(): DeltaScheduler | null {
	if (
		typeof window !== 'undefined' &&
		typeof window.requestAnimationFrame === 'function' &&
		typeof window.cancelAnimationFrame === 'function'
	) {
		return {
			requestFrame: (cb) => window.requestAnimationFrame(cb),
			cancelFrame: (handle) => window.cancelAnimationFrame(handle)
		}
	}
	return null
}

export function createDeltaBuffer(
	onFlush: (sessionId: string, chunks: DeltaChunk[]) => void,
	scheduler?: DeltaScheduler
): DeltaBuffer {
	const pending = new Map<string, DeltaChunk[]>()
	let rafId: number | null = null

	function resolveScheduler(): DeltaScheduler | null {
		return scheduler ?? getDefaultScheduler()
	}

	function cancelRaf(): void {
		if (rafId !== null) {
			resolveScheduler()?.cancelFrame(rafId)
		}
		rafId = null
	}

	function flushSession(sessionId: string): void {
		const chunks = pending.get(sessionId)
		if (!chunks) return
		pending.delete(sessionId)
		if (pending.size === 0) {
			cancelRaf()
		}
		onFlush(sessionId, chunks)
	}

	function flushAll(): void {
		cancelRaf()
		if (pending.size === 0) return
		const batch = [...pending.entries()]
		pending.clear()
		for (const [sessionId, chunks] of batch) {
			onFlush(sessionId, chunks)
		}
	}

	function scheduleRaf(): void {
		if (rafId !== null) return
		const activeScheduler = resolveScheduler()
		if (!activeScheduler) {
			flushAll()
			return
		}
		rafId = activeScheduler.requestFrame(() => {
			rafId = null
			flushAll()
		})
	}

	function push(sessionId: string, kind: DeltaKind, text: string): void {
		if (!text) return
		let chunks = pending.get(sessionId)
		if (!chunks) {
			chunks = []
			pending.set(sessionId, chunks)
		}
		const last = chunks[chunks.length - 1]
		if (last && last.kind === kind) {
			last.text += text
		} else {
			chunks.push({ kind, text })
		}
		scheduleRaf()
	}

	function clear(): void {
		cancelRaf()
		pending.clear()
	}

	return {
		push,
		flushSession,
		flushAll,
		clear
	}
}
