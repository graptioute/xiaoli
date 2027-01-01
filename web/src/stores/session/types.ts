import type { ChatMessage, MessageAttachment, PendingApprovalItem } from '@/api/types.ts'

/** 客户端本地待发送排队消息条目（与服务端 pi 内部的 `QueueState` 区分） */
export type QueuedMessageItem = {
	id: string
	text: string
	attachments?: MessageAttachment[]
	createdAt: string
}

export type DeltaKind = 'thinking' | 'text'

export type DeltaChunk = {
	kind: DeltaKind
	text: string
}

export type StreamCursor = {
	epoch: string
	seq: number
}

export type RawStreamCursor = {
	epoch: string | null
	seq: number
}

/**
 * 本地消息缓存相对于服务端的新鲜度状态：
 * - `fresh`：与实时流完全同步
 * - `stale`：后台无流期间跑过新轮次；切回时清空旧缓存重拉
 * - `reload_on_done`：当前仍在运行但中途漏帧；先继续接增量，等本轮 done 后重拉权威历史
 */
export type CacheSyncState = 'fresh' | 'stale' | 'reload_on_done'

/** 单个会话的双通道 SSE 游标与缓存同步字段 */
export type SessionSyncFields = {
	/**
	 * 明细流上已处理的最新 `(epoch, seq)`，用于去重与断点续传。
	 * 绝不由用户级 `/api/events` 推进（仅无独立流后台续发队列时，用上一轮 `done` 边界做锚定）。
	 */
	cursor: RawStreamCursor | null
	/** 已消费的 `done` 事件键（`${epoch}:${seq}` 或 `seq:${seq}`），防止双通道重复触发本地队列续发 */
	processedDoneKey: string | null
	/** 本地消息缓存新鲜度（显式三态取代易冲突的多布尔标记） */
	cacheState: CacheSyncState
}

/** 单个会话的完整前端运行时状态（Pinia DevTools 单节点聚合视图） */
export type SessionRuntime = SessionSyncFields & {
	messages: ChatMessage[]
	hasMore: boolean
	nextBefore: string | null
	loaded: boolean
	loading: boolean
	loadingOlder: boolean
	sending: boolean
	pendingQueue: QueuedMessageItem[]
	pendingApprovals: PendingApprovalItem[]
	resolvingApprovalIds: string[]
}

/** 创建一个全新的单会话运行时记录 */
export function createEmptySessionRuntime(loaded = false): SessionRuntime {
	return {
		messages: [],
		hasMore: false,
		nextBefore: null,
		loaded,
		loading: false,
		loadingOlder: false,
		sending: false,
		pendingQueue: [],
		pendingApprovals: [],
		resolvingApprovalIds: [],
		cursor: null,
		processedDoneKey: null,
		cacheState: 'fresh'
	}
}
