/**
 * 双通道 SSE 游标、幂等 `doneKey` 与快照历史补拉纯决策函数（零 Vue / Pinia / `@/` 依赖）。
 */
import type {
	RawStreamCursor,
	SessionSyncFields,
	StreamCursor
} from '../../stores/session/types.ts'

export type SnapshotHistorySyncInput = {
	resumed: boolean
	historyLoaded: boolean
	isRunning: boolean
	epochChanged: boolean
	prevSeq: number | null
	latestSeq: number
	hadActiveStreaming: boolean
	wasBusyLocally: boolean
}

export type SnapshotHistorySyncDecision = 'none' | 'reload_now' | 'reload_on_done'

/** 创建空白的双通道同步状态字段 */
export function createEmptySyncFields(): SessionSyncFields {
	return {
		cursor: null,
		processedDoneKey: null,
		cacheState: 'fresh'
	}
}

/**
 * 决定 snapshot 的有效会话状态。
 * 刚发出的请求可能先于服务端状态落库收到 `idle && latestSeq === 0` 的旧快照，
 * 此时保留本地乐观的 `starting` 状态，避免 UI 闪烁回空闲态。
 */
export function resolveSnapshotStatus(
	snapshot: { status: string; latestSeq: number },
	isSendingMessage: boolean
): string {
	if (isSendingMessage && snapshot.status === 'idle' && snapshot.latestSeq === 0) {
		return 'starting'
	}
	return snapshot.status
}

/** 已停止运行的会话在不可续传快照下是否存在本地与服务端差异 */
function hasStoppedSnapshotGap(input: SnapshotHistorySyncInput): boolean {
	return (
		input.epochChanged ||
		input.latestSeq !== (input.prevSeq ?? 0) ||
		input.hadActiveStreaming ||
		input.wasBusyLocally
	)
}

/** 仍在运行的会话在不可续传快照下是否存在漏帧或运行态断层风险 */
function hasRunningSnapshotGap(input: SnapshotHistorySyncInput): boolean {
	const advancedWhileDetached = input.prevSeq !== null && input.latestSeq > input.prevSeq
	const startedWhileLocallyBusy = input.wasBusyLocally && input.latestSeq > 0
	return (
		input.epochChanged ||
		advancedWhileDetached ||
		input.hadActiveStreaming ||
		startedWhileLocallyBusy
	)
}

/**
 * 决定收到 `snapshot` 后是否需要重拉后端权威 JSONL 历史。
 * - 已续传或从未加载过历史：无需补拉
 * - 不可续传且已停止运行：若存在 epoch/序号/运行态差异，立即重拉
 * - 不可续传且仍在运行：登记等本轮 `done` 后再重拉，避免覆盖正在流式生成的消息
 */
export function decideSnapshotHistorySync(
	input: SnapshotHistorySyncInput
): SnapshotHistorySyncDecision {
	if (input.resumed || !input.historyLoaded) {
		return 'none'
	}
	if (!input.isRunning) {
		return hasStoppedSnapshotGap(input) ? 'reload_now' : 'none'
	}
	return hasRunningSnapshotGap(input) ? 'reload_on_done' : 'none'
}

/** [仅会话明细流调用] 校验并推进 `(epoch, seq)`：新 `epoch` 直接重置接受，同 `epoch` 单调递增去重 */
export function acceptDetailSeq(
	sync: SessionSyncFields,
	seq: number,
	epoch?: string | null
): boolean {
	const prev = sync.cursor
	if (epoch && prev?.epoch && epoch !== prev.epoch) {
		sync.cursor = { epoch, seq }
		return true
	}
	if (prev && seq <= prev.seq) {
		return false
	}
	sync.cursor = { epoch: epoch ?? prev?.epoch ?? null, seq }
	return true
}

/** [仅会话明细流 snapshot 调用] 对齐快照游标并返回前序游标及 `epoch` 变化标记 */
export function syncSnapshotCursor(
	sync: SessionSyncFields,
	snapshot: { epoch?: string | null; latestSeq: number; resumed?: boolean }
): { prevCursor: RawStreamCursor | null; epochChanged: boolean } {
	const prevCursor = sync.cursor ? { ...sync.cursor } : null
	const epochChanged = Boolean(
		snapshot.epoch && prevCursor?.epoch && snapshot.epoch !== prevCursor.epoch
	)

	if (snapshot.epoch) {
		sync.cursor = {
			epoch: snapshot.epoch,
			seq: snapshot.latestSeq
		}
	} else if (!snapshot.resumed) {
		sync.cursor = null
	}

	return { prevCursor, epochChanged }
}

/**
 * 返回指定会话用于 SSE 断点续传的 `(epoch, seq)` 游标。
 * 若会话已标记 `stale` 且当前不在运行中，返回 `null` 避免基于过期缓存错误续传。
 */
export function getResumeCursorFromSync(
	sync: SessionSyncFields | undefined,
	isRunning: boolean
): StreamCursor | null {
	if (!sync) return null
	if (sync.cacheState === 'stale' && !isRunning) {
		return null
	}
	if (sync.cursor && sync.cursor.epoch && sync.cursor.seq >= 0) {
		return { epoch: sync.cursor.epoch, seq: sync.cursor.seq }
	}
	return null
}

/**
 * [双通道共享] 校验并登记 `done` 事件幂等键（`${epoch}:${seq}` 或 `seq:${seq}`）。
 * `seq` 为非数字时跳过记录并直接返回 `{ alreadyClaimed: false }`。
 */
export function claimDoneKey(
	sync: SessionSyncFields,
	seq?: number,
	epoch?: string | null
): { alreadyClaimed: boolean } {
	const doneKey =
		typeof seq === 'number' ? (epoch ? `${epoch}:${seq}` : `seq:${seq}`) : null
	if (doneKey === null) {
		return { alreadyClaimed: false }
	}
	const alreadyClaimed = sync.processedDoneKey === doneKey
	sync.processedDoneKey = doneKey
	return { alreadyClaimed }
}

/** [仅无独立流后台续发调用] 标记缓存为 `stale` 并把游标锚定在上一轮 `done` 边界 */
export function markStaleAtBoundary(
	sync: SessionSyncFields,
	boundaryEpoch?: string | null,
	boundarySeq?: number
): void {
	sync.cacheState = 'stale'
	sync.cursor =
		boundaryEpoch && typeof boundarySeq === 'number'
			? { epoch: boundaryEpoch, seq: boundarySeq }
			: null
}

/** 将 `fresh` 标记为 `reload_on_done`（不降级覆盖已有的 `stale` 状态） */
export function markReloadOnDone(sync: SessionSyncFields): void {
	if (sync.cacheState !== 'stale') {
		sync.cacheState = 'reload_on_done'
	}
}

/** 消费 `reload_on_done` 标记并恢复为 `fresh`（仅在当前确为 `reload_on_done` 时返回 `true`） */
export function consumeReloadOnDone(sync: SessionSyncFields): boolean {
	if (sync.cacheState !== 'reload_on_done') {
		return false
	}
	sync.cacheState = 'fresh'
	return true
}
