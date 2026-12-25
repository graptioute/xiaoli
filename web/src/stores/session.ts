/**
 * 会话状态管理 Store（Pinia）。
 *
 * 统一管理各工作区的会话列表、聊天消息分页、流式输出缓冲（按 `sessionId` 分组的 rAF 合帧）、
 * 双通道 SSE 状态同步与断点续传游标、按会话隔离的发送锁、客户端本地排队续发，
 * 以及非运行态 / 不可续传快照下的幽灵流式消息防护。
 */
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import * as sessionsApi from '@/api/sessions.ts'
import type {
	AssistantPart,
	ChatMessage,
	MessageBehavior,
	QueueState,
	SessionView,
	SseSnapshotData,
	UserSessionStatusEvent,
	UserSessionTitleEvent
} from '@/api/types.ts'
import { useWorkspaceStore } from './workspace.ts'

/** 首次加载及向上翻页时每页拉取的历史消息条数 */
const DEFAULT_HISTORY_LIMIT = 10

/** 生成本地临时唯一 ID（优先使用 `crypto.randomUUID`，不可用时降级为时间戳与随机串组合） */
function createId(): string {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID()
	}
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** 客户端本地待发送排队消息条目（与服务端 pi 内部的 `QueueState` 区分） */
export type QueuedMessageItem = {
	id: string
	text: string
	createdAt: string
}

export const useSessionStore = defineStore('session', () => {
	const workspaceStore = useWorkspaceStore()

	// ---- 会话列表、消息与双通道 SSE 状态 ----
	/** 按工作区 ID 分组的会话列表 */
	const sessionsByWorkspace = ref<Record<string, SessionView[]>>({})
	/** 当前选中的活跃会话 ID（新建会话草稿态为 null） */
	const activeSessionId = ref<string | null>(null)
	/** 按会话 ID 缓存的消息列表 */
	const messagesBySession = ref<Record<string, ChatMessage[]>>({})
	/**
	 * 各会话在明细流上已处理的最新 `(epoch, seq)`，用于去重与 `getResumeCursor` 断点续传。
	 * 绝不由用户级 `/api/events` 推进（仅无独立流后台续发队列时，用上一轮 `done` 边界做锚定）。
	 */
	const streamCursorBySession = new Map<string, { epoch: string | null; seq: number }>()
	/** 记录已消费的 `done` 事件键（`${epoch}:${seq}` 或 `seq:${seq}`），防止双通道重复触发本地队列续发 */
	const processedDoneKeyBySession = new Map<string, string>()
	/** 在无独立 SSE 期间由 `/api/events` 推进了新轮次的会话；切回时清空旧缓存并强制重载历史 */
	const staleSessions = new Set<string>()
	/** `snapshot.resumed === false` 且会话仍在运行（或从 stale 切回运行中）时置位，待本轮结束后强制拉取权威 JSONL 历史 */
	const needsHistorySyncOnDone = new Set<string>()
	/** 服务端 pi 内部的 steering / followUp 排队快照 */
	const queueStateBySession = ref<Record<string, QueueState>>({})
	/** 客户端本地待发送排队消息列表（当前轮结束后按序自动发出） */
	const pendingQueueBySession = ref<Record<string, QueuedMessageItem[]>>({})
	/** 各会话是否还有更早的历史消息可翻页加载 */
	const hasMoreBySession = ref<Record<string, boolean>>({})
	/** 各会话向上翻页使用的游标（`before`） */
	const nextBeforeBySession = ref<Record<string, string | null>>({})
	/** 记录各会话是否已完成至少一次历史消息加载 */
	const loadedSessions = ref<Record<string, boolean>>({})

	// ---- 加载态、发送锁与 UI 辅助状态 ----
	const loadingSessions = ref(false)
	const loadingSessionsByWorkspace = ref<Record<string, boolean>>({})
	/** 是否在会话列表中包含已归档会话 */
	const showArchived = ref(false)
	const loadingMessages = ref(false)
	const loadingOlderMessagesBySession = ref<Record<string, boolean>>({})
	const creatingSession = ref(false)
	/** 按会话隔离的发送锁，避免切换会话时相互阻塞 */
	const sendingMessageBySession = ref<Record<string, boolean>>({})
	/** 每次进入新建会话态时递增，用于触发新会话输入框自动聚焦 */
	const newSessionFocusTick = ref(0)
	const error = ref<string | null>(null)

	// ---- 内部控制变量 ----
	let currentUserId: string | null = null
	/** 各会话全量消息加载的递增竞态令牌，用于丢弃过期异步响应 */
	const loadTokenBySession = new Map<string, number>()

	// ---- 内部辅助函数 ----

	/** 查找会话末尾正在流式输出的 assistant 消息，不存在时创建并追加一条 */
	function findOrCreateStreamingAssistant(sessionId: string): ChatMessage {
		const list = messagesBySession.value[sessionId] ?? []
		messagesBySession.value[sessionId] = list
		const last = list[list.length - 1]
		if (last && last.role === 'assistant' && last.streaming) {
			if (!last.parts) {
				last.parts = []
			}
			return last
		}

		const msg: ChatMessage = {
			id: createId(),
			role: 'assistant',
			createdAt: new Date().toISOString(),
			parts: [],
			streaming: true
		}
		list.push(msg)
		return msg
	}

	/** 在工作区会话列表中原地不可变更新指定会话项 */
	function updateSessionInList(sessionId: string, updater: (s: SessionView) => SessionView): void {
		for (const [wsId, list] of Object.entries(sessionsByWorkspace.value)) {
			const idx = list.findIndex((s) => s.id === sessionId)
			if (idx !== -1) {
				const current = list[idx]
				if (current) {
					const nextList = [...list]
					nextList[idx] = updater(current)
					sessionsByWorkspace.value[wsId] = nextList
				}
				return
			}
		}
	}

	// ---- 多流 rAF 合帧缓冲 ----
	type PendingDelta = {
		kind: 'thinking' | 'text'
		text: string
	}
	/** 按 sessionId 分组的待 flush 文本/思考增量，避免多条流并发输出时相互覆盖 */
	const pendingDeltas = new Map<string, PendingDelta>()
	let deltaFlushRaf: number | null = null

	/** 取消尚未执行的 rAF 合帧回调 */
	function cancelDeltaFlush(): void {
		if (deltaFlushRaf !== null && typeof window !== 'undefined') {
			window.cancelAnimationFrame(deltaFlushRaf)
		}
		deltaFlushRaf = null
	}

	/** 将增量文本直接追加到指定会话末尾的流式 assistant 消息中 */
	function appendDeltaToStore(sessionId: string, kind: 'thinking' | 'text', text: string): void {
		const msg = findOrCreateStreamingAssistant(sessionId)
		const parts = msg.parts!
		const tail = parts[parts.length - 1]
		if (tail && tail.type === kind) {
			tail.text += text
		} else {
			parts.push({ type: kind, text })
		}
	}

	/** 刷出缓冲增量：传入 `sessionId` 时仅刷出该会话，省略时全量刷出并取消 rAF */
	function flushPendingDelta(sessionId?: string): void {
		if (sessionId !== undefined) {
			const delta = pendingDeltas.get(sessionId)
			if (!delta) return
			pendingDeltas.delete(sessionId)
			if (pendingDeltas.size === 0) {
				cancelDeltaFlush()
			}
			appendDeltaToStore(sessionId, delta.kind, delta.text)
			return
		}
		cancelDeltaFlush()
		if (pendingDeltas.size === 0) return
		const batch = [...pendingDeltas.entries()]
		pendingDeltas.clear()
		for (const [sid, delta] of batch) {
			appendDeltaToStore(sid, delta.kind, delta.text)
		}
	}

	/** 调度一次 rAF 在下一帧批量写入缓冲增量；非浏览器环境则立即同步刷出 */
	function scheduleDeltaFlush(): void {
		if (deltaFlushRaf !== null) return
		if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
			flushPendingDelta()
			return
		}
		deltaFlushRaf = window.requestAnimationFrame(() => {
			deltaFlushRaf = null
			flushPendingDelta()
		})
	}

	/**
	 * 将文本/思考增量写入合帧缓冲。
	 * 新 part 的首个 chunk 同步落库以保证 0ms 首字响应；同类型后续 chunk 按帧合并。
	 */
	function queueDelta(sessionId: string, kind: 'thinking' | 'text', text: string): void {
		if (!text) return
		const existing = pendingDeltas.get(sessionId)
		if (existing && existing.kind !== kind) {
			flushPendingDelta(sessionId)
		}
		// 新 part 的首个 chunk 同步写入，保证 UI 0ms 首字响应
		const list = messagesBySession.value[sessionId]
		const last = list?.[list.length - 1]
		const tail =
			last && last.role === 'assistant' && last.streaming
				? last.parts?.[last.parts.length - 1]
				: undefined
		if (!tail || tail.type !== kind) {
			appendDeltaToStore(sessionId, kind, text)
			return
		}
		const current = pendingDeltas.get(sessionId)
		if (current) {
			current.text += text
		} else {
			pendingDeltas.set(sessionId, { kind, text })
		}
		scheduleDeltaFlush()
	}

	/** 判断会话状态是否属于执行中（`running` 或 `starting`） */
	function isRunningStatus(status: string | null | undefined): boolean {
		return status === 'running' || status === 'starting'
	}

	/** 供 `useSessionEvents` 判断切走的非活跃会话是否仍需在后台保持 SSE 连接 */
	function shouldKeepStreamAlive(sessionId: string): boolean {
		if (sendingMessageBySession.value[sessionId]) {
			return true
		}
		return isRunningStatus(findSessionById(sessionId)?.status)
	}

	/** 先 flush 该会话待写入增量，再关闭末尾 assistant 消息的 `streaming` 标记（防幽灵流式气泡） */
	function stopStreamingTail(sessionId: string): boolean {
		flushPendingDelta(sessionId)
		const list = messagesBySession.value[sessionId]
		const last = list?.[list.length - 1]
		if (last && last.role === 'assistant' && last.streaming) {
			last.streaming = false
			return true
		}
		return false
	}

	/** 校验并推进明细流序号游标：新 `epoch` 直接重置接受，同 `epoch` 内按 `seq` 单调递增去重 */
	function acceptSeq(sessionId: string, seq: number, epoch?: string | null): boolean {
		const prev = streamCursorBySession.get(sessionId)
		if (epoch && prev?.epoch && epoch !== prev.epoch) {
			streamCursorBySession.set(sessionId, { epoch, seq })
			return true
		}
		if (prev && seq <= prev.seq) {
			return false
		}
		streamCursorBySession.set(sessionId, { epoch: epoch ?? prev?.epoch ?? null, seq })
		return true
	}

	/**
	 * 返回指定会话用于 SSE 断点续传的 `(epoch, seq)` 游标。
	 * 若会话已被标记为 `stale` 且当前不在运行中，则返回 `null` 避免基于过期缓存错误续传。
	 */
	function getResumeCursor(sessionId: string): { epoch: string; seq: number } | null {
		if (staleSessions.has(sessionId) && !isRunningStatus(findSessionById(sessionId)?.status)) {
			return null
		}
		const cursor = streamCursorBySession.get(sessionId)
		if (cursor && cursor.epoch && cursor.seq >= 0) {
			return { epoch: cursor.epoch, seq: cursor.seq }
		}
		return null
	}

	/**
	 * 弹出并自动发送指定会话本地排队中的下一条消息。
	 * 当 `opts.markStale` 为 true（无独立 SSE、由用户级流触发后台续发）时，
	 * 标记会话为 `stale` 并将游标锚定在上一轮 `done` 的边界 `(boundaryEpoch, boundarySeq)`。
	 */
	function flushNextQueuedMessage(
		sessionId: string,
		opts?: { markStale?: boolean; boundaryEpoch?: string | null; boundarySeq?: number }
	): void {
		const pending = pendingQueueBySession.value[sessionId]
		if (!pending || pending.length === 0) return

		const [next, ...rest] = pending
		pendingQueueBySession.value[sessionId] = rest
		if (!next) return

		if (opts?.markStale) {
			staleSessions.add(sessionId)
			if (opts.boundaryEpoch && typeof opts.boundarySeq === 'number') {
				streamCursorBySession.set(sessionId, {
					epoch: opts.boundaryEpoch,
					seq: opts.boundarySeq
				})
			} else {
				streamCursorBySession.delete(sessionId)
			}
		}

		void sendMessage(next.text, 'new', sessionId).catch(() => {
			// 错误状态已由 sendMessage 写入 error
		})
	}

	/** 反查指定会话所属的工作区 ID */
	function findWorkspaceIdForSession(sessionId: string): string | null {
		for (const [wsId, list] of Object.entries(sessionsByWorkspace.value)) {
			if (list.some((s) => s.id === sessionId)) {
				return wsId
			}
		}
		return null
	}

	// ---- Computed 派生状态 ----
	/** 当前工作区下的会话列表 */
	const activeSessions = computed(() => {
		if (!workspaceStore.activeWorkspaceId) return []
		return sessionsByWorkspace.value[workspaceStore.activeWorkspaceId] ?? []
	})

	/** 当前选中的活跃会话对象 */
	const activeSession = computed(
		() => activeSessions.value.find((s) => s.id === activeSessionId.value) ?? null
	)

	/** 当前活跃会话的消息列表 */
	const activeMessages = computed(() => {
		if (!activeSessionId.value) return []
		return messagesBySession.value[activeSessionId.value] ?? []
	})

	/** 当前活跃会话的服务端排队快照 */
	const activeQueue = computed<QueueState>(() => {
		if (!activeSessionId.value) {
			return { steering: [], followUp: [] }
		}
		return queueStateBySession.value[activeSessionId.value] ?? { steering: [], followUp: [] }
	})

	/** 当前活跃会话的客户端本地待发送队列 */
	const activePendingQueue = computed<QueuedMessageItem[]>(() => {
		if (!activeSessionId.value) return []
		return pendingQueueBySession.value[activeSessionId.value] ?? []
	})

	/** 当前活跃会话是否还有更早的历史消息 */
	const activeHasMore = computed(() =>
		activeSessionId.value ? Boolean(hasMoreBySession.value[activeSessionId.value]) : false
	)

	/** 当前活跃会话是否已完成首次历史加载 */
	const isActiveSessionLoaded = computed(() =>
		activeSessionId.value ? Boolean(loadedSessions.value[activeSessionId.value]) : false
	)

	/** 当前活跃会话是否正在向上翻页加载更早消息 */
	const loadingOlderMessages = computed(() =>
		activeSessionId.value ? Boolean(loadingOlderMessagesBySession.value[activeSessionId.value]) : false
	)

	/** 当前活跃会话是否正处于发送请求中 */
	const sendingMessage = computed(() =>
		activeSessionId.value ? Boolean(sendingMessageBySession.value[activeSessionId.value]) : false
	)

	/** 当前活跃会话是否正在执行（`running` 或 `starting`） */
	const isActiveSessionBusy = computed(() => isRunningStatus(activeSession.value?.status))

	/** 当前活跃会话是否存在服务端 steering 或 followUp 排队消息 */
	const hasActiveQueue = computed(
		() => activeQueue.value.steering.length > 0 || activeQueue.value.followUp.length > 0
	)

	// ---- 上下文与重置 ----

	/** 更新当前登录用户上下文 */
	function setUserContext(userId: string): void {
		if (currentUserId === userId) return
		currentUserId = userId
	}

	/** 清除当前错误提示 */
	function clearError(): void {
		error.value = null
	}

	/** 重置全部会话状态并取消挂起的 rAF 回调（用于登出或切换账号） */
	function reset(): void {
		currentUserId = null
		loadTokenBySession.clear()
		sessionsByWorkspace.value = {}
		activeSessionId.value = null
		loadingSessions.value = false
		loadingSessionsByWorkspace.value = {}
		showArchived.value = false
		cancelDeltaFlush()
		pendingDeltas.clear()
		messagesBySession.value = {}
		streamCursorBySession.clear()
		processedDoneKeyBySession.clear()
		staleSessions.clear()
		needsHistorySyncOnDone.clear()
		queueStateBySession.value = {}
		pendingQueueBySession.value = {}
		hasMoreBySession.value = {}
		nextBeforeBySession.value = {}
		loadedSessions.value = {}
		loadingMessages.value = false
		loadingOlderMessagesBySession.value = {}
		creatingSession.value = false
		sendingMessageBySession.value = {}
		newSessionFocusTick.value = 0
		error.value = null
	}

	// ---- 消息加载与分页 ----

	/**
	 * 拉取指定会话最新一页历史消息。
	 * 使用 `loadTokenBySession` 令牌丢弃过期响应，避免并发切换或重复拉取互相覆盖；
	 * 仅当 `preserveStreaming !== false` 且会话仍在运行中时才保留本地流式尾消息，防止产生重复的幽灵气泡。
	 */
	async function loadSessionMessages(
		sessionId: string,
		options?: { force?: boolean; preserveStreaming?: boolean }
	): Promise<void> {
		if (!options?.force && loadedSessions.value[sessionId]) {
			return
		}

		const token = (loadTokenBySession.get(sessionId) ?? 0) + 1
		loadTokenBySession.set(sessionId, token)

		const showLoading = activeSessionId.value === sessionId && !loadedSessions.value[sessionId]
		if (showLoading) {
			loadingMessages.value = true
		}

		try {
			const page = await sessionsApi.getSessionMessages(sessionId, {
				limit: DEFAULT_HISTORY_LIMIT
			})
			if (loadTokenBySession.get(sessionId) !== token) {
				return
			}

			flushPendingDelta(sessionId)
			const existing = messagesBySession.value[sessionId] ?? []
			const tail = existing[existing.length - 1]
			const canPreserveStreaming =
				options?.preserveStreaming !== false && isRunningStatus(findSessionById(sessionId)?.status)
			if (canPreserveStreaming && tail && tail.role === 'assistant' && tail.streaming) {
				const seenIds = new Set(page.messages.map((m) => m.id))
				messagesBySession.value[sessionId] = seenIds.has(tail.id)
					? [...page.messages]
					: [...page.messages, tail]
			} else {
				messagesBySession.value[sessionId] = page.messages
			}

			hasMoreBySession.value[sessionId] = page.hasMore
			nextBeforeBySession.value[sessionId] = page.nextBefore
			loadedSessions.value[sessionId] = true
		} catch (err) {
			if (loadTokenBySession.get(sessionId) === token && activeSessionId.value === sessionId) {
				error.value = err instanceof Error ? err.message : '加载历史消息失败'
			}
		} finally {
			if (loadTokenBySession.get(sessionId) === token && activeSessionId.value === sessionId) {
				loadingMessages.value = false
			}
		}
	}

	/**
	 * 基于 `nextBefore` 游标向上翻页加载更早的历史消息并按 ID 去重合并。
	 * 若后端返回相同的 `nextBefore` 游标则停止翻页，防止无限循环请求。
	 */
	async function loadOlderMessages(sessionId?: string): Promise<boolean> {
		const sid = sessionId ?? activeSessionId.value
		if (!sid || loadingOlderMessagesBySession.value[sid] || !hasMoreBySession.value[sid]) {
			return false
		}
		const before = nextBeforeBySession.value[sid]
		if (!before) {
			hasMoreBySession.value[sid] = false
			return false
		}

		loadingOlderMessagesBySession.value = {
			...loadingOlderMessagesBySession.value,
			[sid]: true
		}
		try {
			const page = await sessionsApi.getSessionMessages(sid, {
				limit: DEFAULT_HISTORY_LIMIT,
				before
			})
			if (!loadedSessions.value[sid]) {
				return false
			}
			const existing = messagesBySession.value[sid] ?? []
			const existingIds = new Set(existing.map((m) => m.id))
			const older = page.messages.filter((m) => !existingIds.has(m.id))
			messagesBySession.value[sid] = [...older, ...existing]
			const nextBefore = page.nextBefore
			const hasNextPage = Boolean(page.hasMore && nextBefore && nextBefore !== before)
			hasMoreBySession.value[sid] = hasNextPage
			nextBeforeBySession.value[sid] = hasNextPage ? nextBefore : null
			return true
		} catch (err) {
			if (activeSessionId.value === sid) {
				error.value = err instanceof Error ? err.message : '加载更早消息失败'
			}
			return false
		} finally {
			loadingOlderMessagesBySession.value = {
				...loadingOlderMessagesBySession.value,
				[sid]: false
			}
		}
	}

	// ---- 工作区与会话 CRUD ----

	/** 拉取指定工作区的会话列表（是否含归档取决于 `showArchived`） */
	async function loadSessionsForWorkspace(workspaceId: string): Promise<SessionView[]> {
		loadingSessionsByWorkspace.value = {
			...loadingSessionsByWorkspace.value,
			[workspaceId]: true
		}
		try {
			const sessions = await sessionsApi.listSessions(workspaceId, {
				archived: showArchived.value ? 'include' : 'exclude'
			})
			sessionsByWorkspace.value[workspaceId] = sessions
			return sessions
		} finally {
			loadingSessionsByWorkspace.value = {
				...loadingSessionsByWorkspace.value,
				[workspaceId]: false
			}
		}
	}

	/** 切换是否显示已归档会话，并刷新全部工作区的会话列表 */
	async function toggleShowArchived(): Promise<void> {
		showArchived.value = !showArchived.value
		const list = workspaceStore.workspaces
		if (list.length === 0) return

		await Promise.allSettled(list.map((w) => loadSessionsForWorkspace(w.id)))

		if (activeSessionId.value && !findWorkspaceIdForSession(activeSessionId.value)) {
			const wsSessions = workspaceStore.activeWorkspaceId
				? (sessionsByWorkspace.value[workspaceStore.activeWorkspaceId] ?? [])
				: []
			activeSessionId.value = wsSessions[0]?.id ?? null
			if (activeSessionId.value) {
				void loadSessionMessages(activeSessionId.value)
			}
		}
	}

	/** 在所有已加载工作区的会话列表中查找指定会话 */
	function findSessionById(sessionId: string): SessionView | null {
		for (const list of Object.values(sessionsByWorkspace.value)) {
			const found = list.find((s) => s.id === sessionId)
			if (found) return found
		}
		return null
	}

	/** 重命名指定会话；标题为空返回 false，无变更时直接返回 true */
	async function renameSession(sessionId: string, title: string): Promise<boolean> {
		const trimmed = title.trim()
		if (!trimmed) return false

		const current = findSessionById(sessionId)
		if (current && current.title === trimmed) {
			return true
		}

		error.value = null
		try {
			const updated = await sessionsApi.updateSession(sessionId, { title: trimmed })
			updateSessionInList(sessionId, () => updated)
			return true
		} catch (err) {
			error.value = err instanceof Error ? err.message : '重命名会话失败'
			return false
		}
	}

	/** 切换会话置顶状态（已归档会话不支持置顶） */
	async function togglePinSession(sessionId: string): Promise<void> {
		const current = findSessionById(sessionId)
		if (!current || current.archivedAt) return

		error.value = null
		try {
			const updated = await sessionsApi.updateSession(sessionId, {
				pinned: !current.pinnedAt
			})
			updateSessionInList(sessionId, () => updated)
		} catch (err) {
			error.value = err instanceof Error ? err.message : '更新置顶状态失败'
		}
	}

	/** 归档指定会话；未显示已归档时将其从列表移除，并在需要时自动切至下一条会话 */
	async function archiveSession(sessionId: string): Promise<void> {
		const current = findSessionById(sessionId)
		if (!current) return

		error.value = null
		try {
			const updated = await sessionsApi.updateSession(sessionId, { archived: true })
			if (showArchived.value) {
				updateSessionInList(sessionId, () => updated)
				return
			}

			const wsId = current.workspaceId
			const prev = sessionsByWorkspace.value[wsId] ?? []
			const next = prev.filter((s) => s.id !== sessionId)
			sessionsByWorkspace.value[wsId] = next

			if (activeSessionId.value === sessionId) {
				activeSessionId.value = next[0]?.id ?? null
				if (activeSessionId.value) {
					void loadSessionMessages(activeSessionId.value)
				}
			}
		} catch (err) {
			error.value = err instanceof Error ? err.message : '归档会话失败'
		}
	}

	/** 取消归档指定会话，并同步更新或插回对应工作区列表头部 */
	async function unarchiveSession(sessionId: string): Promise<void> {
		const current = findSessionById(sessionId)
		error.value = null
		try {
			const updated = await sessionsApi.updateSession(sessionId, { archived: false })
			if (current) {
				updateSessionInList(sessionId, () => updated)
			} else {
				const wsId = updated.workspaceId
				const prev = sessionsByWorkspace.value[wsId] ?? []
				sessionsByWorkspace.value[wsId] = [updated, ...prev]
			}
		} catch (err) {
			error.value = err instanceof Error ? err.message : '取消归档失败'
		}
	}

	// ---- 导航、创建与选择 ----

	/** 初始化加载所有工作区及其会话列表，并选定默认工作区与会话 */
	async function bootstrapWorkspaces(): Promise<void> {
		error.value = null
		try {
			const list = await workspaceStore.loadWorkspaces()
			if (list.length === 0) {
				activeSessionId.value = null
				return
			}

			loadingSessions.value = true
			try {
				await Promise.allSettled(list.map((w) => loadSessionsForWorkspace(w.id)))

				const stillExists = list.some((w) => w.id === workspaceStore.activeWorkspaceId)
				const firstWithSessions = list.find(
					(w) => (sessionsByWorkspace.value[w.id]?.length ?? 0) > 0
				)
				const targetWsId = stillExists
					? workspaceStore.activeWorkspaceId!
					: (firstWithSessions?.id ?? list[0]!.id)

				workspaceStore.setActiveWorkspace(targetWsId)
				const wsSessions = sessionsByWorkspace.value[targetWsId] ?? []
				const stillInWs = wsSessions.some((s) => s.id === activeSessionId.value)
				if (!stillInWs) {
					activeSessionId.value = wsSessions[0]?.id ?? null
				}
				if (activeSessionId.value) {
					void loadSessionMessages(activeSessionId.value)
				}
			} finally {
				loadingSessions.value = false
			}
		} catch (err) {
			error.value = err instanceof Error ? err.message : '加载工作区失败'
		}
	}

	/** 切换当前工作区，刷新其会话列表并按需切换活跃会话 */
	async function selectWorkspace(workspaceId: string): Promise<void> {
		workspaceStore.setActiveWorkspace(workspaceId)
		loadingSessions.value = true
		error.value = null
		try {
			const sessions = await loadSessionsForWorkspace(workspaceId)
			const stillInWs = sessions.some((s) => s.id === activeSessionId.value)
			if (!stillInWs) {
				activeSessionId.value = sessions[0]?.id ?? null
			}
			if (activeSessionId.value) {
				void loadSessionMessages(activeSessionId.value)
			}
		} catch (err) {
			error.value = err instanceof Error ? err.message : '加载会话列表失败'
		} finally {
			loadingSessions.value = false
		}
	}

	/** 切换到指定会话；若命中 `staleSessions`，清空过期缓存并强制重载历史消息 */
	function selectSession(sessionId: string, workspaceId?: string): void {
		flushPendingDelta()
		const resolvedWsId = workspaceId ?? findWorkspaceIdForSession(sessionId)
		if (resolvedWsId && resolvedWsId !== workspaceStore.activeWorkspaceId) {
			workspaceStore.setActiveWorkspace(resolvedWsId)
		}
		if (staleSessions.has(sessionId)) {
			staleSessions.delete(sessionId)
			const running = isRunningStatus(findSessionById(sessionId)?.status)
			messagesBySession.value[sessionId] = []
			loadedSessions.value[sessionId] = false
			// 未运行则丢弃旧游标走全量拉取；仍在运行则保留游标并在结束时强制同步权威历史
			if (!running) {
				streamCursorBySession.delete(sessionId)
			} else {
				needsHistorySyncOnDone.add(sessionId)
			}
			activeSessionId.value = sessionId
			error.value = null
			loadingMessages.value = true
			void loadSessionMessages(sessionId, { force: true, preserveStreaming: running })
			return
		}
		activeSessionId.value = sessionId
		error.value = null
		loadingMessages.value = !loadedSessions.value[sessionId]
		void loadSessionMessages(sessionId)
	}

	/** 进入新建会话草稿态，并递增 `newSessionFocusTick` 触发输入框聚焦 */
	function startNewSession(workspaceId?: string): void {
		flushPendingDelta()
		if (workspaceId) {
			workspaceStore.setActiveWorkspace(workspaceId)
		} else if (!workspaceStore.activeWorkspaceId && workspaceStore.workspaces.length > 0) {
			workspaceStore.setActiveWorkspace(workspaceStore.workspaces[0]!.id)
		}
		activeSessionId.value = null
		error.value = null
		newSessionFocusTick.value += 1
	}

	/** 在指定（或当前）工作区创建新会话并立即切换为活跃会话 */
	async function createSession(title?: string, workspaceId?: string): Promise<SessionView | null> {
		const wsId = workspaceId ?? workspaceStore.activeWorkspaceId
		if (!wsId) return null
		workspaceStore.setActiveWorkspace(wsId)
		try {
			const session = await sessionsApi.createSession(wsId, title)
			const prev = sessionsByWorkspace.value[wsId] ?? []
			sessionsByWorkspace.value[wsId] = [session, ...prev]
			messagesBySession.value[session.id] = []
			hasMoreBySession.value[session.id] = false
			nextBeforeBySession.value[session.id] = null
			loadedSessions.value[session.id] = true
			activeSessionId.value = session.id
			loadingMessages.value = false
			error.value = null
			return session
		} catch (err) {
			error.value = err instanceof Error ? err.message : '创建会话失败'
			throw err
		}
	}

	/** 创建新会话并立即发送首条消息（期间通过 `creatingSession` 防止重复提交） */
	async function createSessionAndSend(
		text: string,
		workspaceId?: string
	): Promise<SessionView | null> {
		const trimmed = text.trim()
		const wsId = workspaceId ?? workspaceStore.activeWorkspaceId
		if (!trimmed || !wsId || creatingSession.value) {
			return null
		}

		creatingSession.value = true
		error.value = null
		let created: SessionView | null = null
		try {
			created = await createSession(undefined, wsId)
		} finally {
			creatingSession.value = false
		}

		if (!created) {
			return null
		}

		await sendMessage(trimmed, 'new')
		return created
	}

	// ---- 客户端本地排队操作 ----

	/** 将一条消息加入指定（或当前）会话的本地待发送队列 */
	function enqueueMessage(text: string, sessionId?: string): QueuedMessageItem | null {
		const trimmed = text.trim()
		const sid = sessionId ?? activeSessionId.value
		if (!sid || !trimmed) return null

		const item: QueuedMessageItem = {
			id: createId(),
			text: trimmed,
			createdAt: new Date().toISOString()
		}
		const prev = pendingQueueBySession.value[sid] ?? []
		pendingQueueBySession.value[sid] = [...prev, item]
		return item
	}

	/** 修改本地排队中某条消息的文本 */
	function updateQueuedMessage(itemId: string, text: string, sessionId?: string): void {
		const trimmed = text.trim()
		const sid = sessionId ?? activeSessionId.value
		if (!sid || !trimmed) return

		const prev = pendingQueueBySession.value[sid]
		if (!prev) return
		pendingQueueBySession.value[sid] = prev.map((item) =>
			item.id === itemId ? { ...item, text: trimmed } : item
		)
	}

	/** 从本地待发送队列中移除指定消息 */
	function removeQueuedMessage(itemId: string, sessionId?: string): void {
		const sid = sessionId ?? activeSessionId.value
		if (!sid) return

		const prev = pendingQueueBySession.value[sid]
		if (!prev) return
		pendingQueueBySession.value[sid] = prev.filter((item) => item.id !== itemId)
	}

	/** 立即发送本地队列中的指定消息：目标会话运行中时走 `steer`，否则走 `new` */
	async function sendQueuedNow(itemId: string, sessionId?: string): Promise<void> {
		const sid = sessionId ?? activeSessionId.value
		if (!sid) return

		const prev = pendingQueueBySession.value[sid]
		const item = prev?.find((entry) => entry.id === itemId)
		if (!item || !prev) return

		const target = findSessionById(sid)
		const behavior: MessageBehavior =
			target?.status === 'running' || target?.status === 'starting' ? 'steer' : 'new'

		pendingQueueBySession.value[sid] = prev.filter((entry) => entry.id !== itemId)
		await sendMessage(item.text, behavior, sid)
	}

	// ---- 消息发送与中止 ----

	/**
	 * 发送消息到指定（或当前）会话。
	 * - 使用 `sendingMessageBySession` 按会话加锁，避免并发重复发送；
	 * - 非 `stale` 会话执行本地乐观追加，并将状态乐观切为 `starting`（若已在 `running` 则保持）；
	 * - 请求失败时（非 `stale`）追加错误气泡并回写会话状态为 `failed`。
	 */
	async function sendMessage(
		text: string,
		behavior: MessageBehavior = 'new',
		sessionId?: string
	): Promise<void> {
		const session = sessionId ? findSessionById(sessionId) : activeSession.value
		const trimmed = text.trim()
		if (!session || !trimmed || sendingMessageBySession.value[session.id]) return

		const isActive = activeSessionId.value === session.id
		if (isActive) {
			error.value = null
		}
		sendingMessageBySession.value = {
			...sendingMessageBySession.value,
			[session.id]: true
		}

		const isStale = staleSessions.has(session.id)
		if (!isStale) {
			flushPendingDelta(session.id)
			const list = messagesBySession.value[session.id] ?? []
			messagesBySession.value[session.id] = list
			list.push({
				id: createId(),
				role: 'user',
				createdAt: new Date().toISOString(),
				text: trimmed,
				behavior
			})
		}

		updateSessionInList(session.id, (s) => ({
			...s,
			status: s.status === 'running' ? 'running' : 'starting',
			lastError: null
		}))

		try {
			await sessionsApi.sendMessage(session.id, {
				text: trimmed,
				behavior,
				clientMessageId: createId()
			})
		} catch (err) {
			const msg = err instanceof Error ? err.message : '发送消息失败'
			if (activeSessionId.value === session.id) {
				error.value = msg
			}
			if (!staleSessions.has(session.id)) {
				const assistant = findOrCreateStreamingAssistant(session.id)
				assistant.parts?.push({ type: 'error', message: msg })
				assistant.streaming = false
			}
			updateSessionInList(session.id, (s) => ({
				...s,
				status: 'failed',
				lastError: msg
			}))
			throw err
		} finally {
			const next = { ...sendingMessageBySession.value }
			delete next[session.id]
			sendingMessageBySession.value = next
		}
	}

	/** 中止当前活跃会话正在进行的执行 */
	async function abortActiveSession(): Promise<void> {
		const session = activeSession.value
		if (!session) return
		error.value = null
		try {
			await sessionsApi.abortSession(session.id)
		} catch (err) {
			error.value = err instanceof Error ? err.message : '停止会话失败'
		}
	}

	// ---- 会话明细流 SSE 事件处理器（/api/sessions/:id/events） ----

	/**
	 * 处理服务端初始或补发后发送的会话快照。
	 * - 发送请求进行中时，保留 `starting` 避免被尚未更新的 `idle && latestSeq === 0` 旧快照瞬时覆写；
	 * - 若服务端处于非运行态，立即终止末尾 assistant 的 `streaming` 状态；
	 * - 按 `epoch` / `resumed` 更新或清理 `streamCursorBySession`；
	 * - 不可续传（`!data.resumed`）且已加载过历史时：非运行态立即强制重载，运行态登记 `needsHistorySyncOnDone` 待结束后重载。
	 */
	function handleSnapshot(data: SseSnapshotData): void {
		const prevSession = findSessionById(data.sessionId)
		const prevCursor = streamCursorBySession.get(data.sessionId)
		// 刚发出的请求可能先于服务端状态落库收到旧快照，避免把 starting 回写成 idle
		const effectiveStatus =
			sendingMessageBySession.value[data.sessionId] &&
			data.status === 'idle' &&
			data.latestSeq === 0
				? 'starting'
				: data.status

		updateSessionInList(data.sessionId, (s) => ({
			...s,
			status: effectiveStatus,
			model: data.model,
			thinking: data.thinking
		}))

		const list = messagesBySession.value[data.sessionId]
		const last = list?.[list.length - 1]
		const hadActiveStreaming = Boolean(last && last.role === 'assistant' && last.streaming)

		if (!isRunningStatus(effectiveStatus)) {
			stopStreamingTail(data.sessionId)
		}

		const epochChanged = Boolean(
			data.epoch && prevCursor?.epoch && data.epoch !== prevCursor.epoch
		)
		const wasBusyLocally = isRunningStatus(prevSession?.status)

		if (data.epoch) {
			streamCursorBySession.set(data.sessionId, {
				epoch: data.epoch,
				seq: data.latestSeq
			})
		} else if (!data.resumed) {
			streamCursorBySession.delete(data.sessionId)
		}

		if (!data.resumed && loadedSessions.value[data.sessionId]) {
			if (!isRunningStatus(effectiveStatus)) {
				if (
					epochChanged ||
					data.latestSeq !== (prevCursor?.seq ?? 0) ||
					hadActiveStreaming ||
					wasBusyLocally
				) {
					needsHistorySyncOnDone.delete(data.sessionId)
					void loadSessionMessages(data.sessionId, { force: true, preserveStreaming: false })
				}
			} else if (
				epochChanged ||
				(prevCursor && data.latestSeq > prevCursor.seq) ||
				hadActiveStreaming ||
				(wasBusyLocally && data.latestSeq > 0)
			) {
				needsHistorySyncOnDone.add(data.sessionId)
			}
		}
	}

	/** 处理会话状态变更；进入非运行态时终止流式尾并消费 `needsHistorySyncOnDone` 强制同步历史 */
	function handleStatus(data: {
		sessionId: string
		epoch?: string
		seq?: number
		state: string
	}): void {
		if (typeof data.seq === 'number' && !acceptSeq(data.sessionId, data.seq, data.epoch)) {
			return
		}
		updateSessionInList(data.sessionId, (s) => ({
			...s,
			status: data.state
		}))
		if (!isRunningStatus(data.state)) {
			stopStreamingTail(data.sessionId)
			if (needsHistorySyncOnDone.delete(data.sessionId)) {
				void loadSessionMessages(data.sessionId, { force: true, preserveStreaming: false })
			}
		}
	}

	/** 处理助手回复文本增量（经序号去重后送入 rAF 合帧缓冲） */
	function handleAssistantDelta(
		sessionId: string,
		seq: number,
		text: string,
		epoch?: string
	): void {
		console.log('handleAssistantDelta....')
		if (!acceptSeq(sessionId, seq, epoch)) return
		queueDelta(sessionId, 'text', text)
	}

	/** 处理思考过程文本增量（经序号去重后送入 rAF 合帧缓冲） */
	function handleThinkingDelta(
		sessionId: string,
		seq: number,
		text: string,
		epoch?: string
	): void {
		console.log('handleThinkingDelta....')
		if (!acceptSeq(sessionId, seq, epoch)) return
		queueDelta(sessionId, 'thinking', text)
	}

	/** 处理工具开始执行事件：先 flush 文本增量以保证渲染顺序，再追加 running 工具卡片 */
	function handleToolStart(
		sessionId: string,
		seq: number,
		payload: { call_id: string; name: string; args: unknown },
		epoch?: string
	): void {
		console.log('handleToolStart....')
		if (!acceptSeq(sessionId, seq, epoch)) return
		flushPendingDelta(sessionId)
		const msg = findOrCreateStreamingAssistant(sessionId)
		const parts = msg.parts!
		parts.push({
			type: 'tool',
			callId: payload.call_id,
			name: payload.name,
			args: payload.args,
			status: 'running',
			durationMs: null,
			result: null
		})
	}

	/** 处理工具执行中间状态更新事件（当前仅推进序号游标以保持连续去重） */
	function handleToolUpdate(
		sessionId: string,
		seq: number,
		_payload: { call_id: string; name: string },
		epoch?: string
	): void {
		console.log('handleToolUpdate....')
		acceptSeq(sessionId, seq, epoch)
	}

	/** 处理工具执行结束事件：先 flush 增量，再逆序按 `callId` 回填结果；未命中时兜底追加一条 */
	function handleToolEnd(
		sessionId: string,
		seq: number,
		payload: {
			call_id: string
			name: string
			is_error: boolean
			duration_ms: number | null
			result: unknown
		},
		epoch?: string
	): void {
		console.log('handleToolEnd....')
		if (!acceptSeq(sessionId, seq, epoch)) return
		flushPendingDelta(sessionId)
		const msg = findOrCreateStreamingAssistant(sessionId)
		const parts = msg.parts!
		const target = [...parts]
			.reverse()
			.find(
				(p): p is Extract<AssistantPart, { type: 'tool' }> =>
					p.type === 'tool' && p.callId === payload.call_id
			)

		if (target) {
			target.status = payload.is_error ? 'error' : 'done'
			target.durationMs = payload.duration_ms
			target.result = payload.result
		} else {
			parts.push({
				type: 'tool',
				callId: payload.call_id,
				name: payload.name,
				args: null,
				status: payload.is_error ? 'error' : 'done',
				durationMs: payload.duration_ms,
				result: payload.result
			})
		}
	}

	/** 更新服务端 pi 内部 steering / followUp 排队快照 */
	function handleQueue(
		sessionId: string,
		seq: number,
		payload: { steering: string[]; follow_up: string[] },
		epoch?: string
	): void {
		if (!acceptSeq(sessionId, seq, epoch)) return
		queueStateBySession.value[sessionId] = {
			steering: payload.steering,
			followUp: payload.follow_up
		}
	}

	/** 更新会话标题 */
	function handleTitle(
		sessionId: string,
		seq: number,
		payload: { title?: string },
		epoch?: string
	): void {
		if (!acceptSeq(sessionId, seq, epoch)) return
		if (payload.title) {
			updateSessionInList(sessionId, (s) => ({ ...s, title: payload.title! }))
		}
	}

	/** 处理终态业务错误事件：先 flush 增量，再写入错误气泡、关闭流式态并标记会话为 `failed` */
	function handleError(
		sessionId: string,
		seq: number,
		payload: { message: string; retryable?: boolean },
		epoch?: string
	): void {
		if (!acceptSeq(sessionId, seq, epoch)) return
		flushPendingDelta(sessionId)
		const msg = findOrCreateStreamingAssistant(sessionId)
		msg.parts!.push({ type: 'error', message: payload.message })
		msg.streaming = false
		updateSessionInList(sessionId, (s) => ({
			...s,
			status: 'failed',
			lastError: payload.message
		}))
	}

	/**
	 * 处理本轮执行结束事件。
	 * - 通过 `doneKey`（`${epoch}:${seq}`）与用户级流共享去重，避免重复续发本地队列；
	 * - 关闭末尾流式状态并按需标记 `aborted`，清空服务端队列并将状态置回 `idle`；
	 * - 消费 `needsHistorySyncOnDone` 触发权威历史重载；
	 * - 同步调用 `flushNextQueuedMessage({ markStale: false })`，确保在 `useSessionEvents`
	 *   执行 `maybeReleaseBackgroundStream` 前已置位发送中状态，从而实现后台多轮连续输出不断流。
	 */
	function handleDone(
		sessionId: string,
		seq: number,
		payload: { aborted?: boolean },
		epoch?: string
	): void {
		if (!acceptSeq(sessionId, seq, epoch)) return
		const doneKey = epoch ? `${epoch}:${seq}` : `seq:${seq}`
		const alreadyFlushed = processedDoneKeyBySession.get(sessionId) === doneKey
		processedDoneKeyBySession.set(sessionId, doneKey)

		flushPendingDelta(sessionId)
		const list = messagesBySession.value[sessionId]
		const last = list?.[list.length - 1]
		if (last && last.role === 'assistant') {
			last.streaming = false
			if (payload.aborted) {
				last.aborted = true
			}
		}
		queueStateBySession.value[sessionId] = { steering: [], followUp: [] }
		updateSessionInList(sessionId, (s) => ({
			...s,
			status: 'idle'
		}))

		if (needsHistorySyncOnDone.delete(sessionId)) {
			void loadSessionMessages(sessionId, { force: true, preserveStreaming: false })
		}

		// 必须在返回给 useSessionEvents 判定后台流释放之前同步触发，以维持多轮连续保活
		if (!payload.aborted && !alreadyFlushed) {
			flushNextQueuedMessage(sessionId, {
				markStale: false
			})
		}
	}

	// ---- 用户级生命周期流 SSE 事件处理器（/api/events） ----

	/**
	 * 处理用户级 SSE 推送的会话状态事件（**绝不推进 `streamCursorBySession`**，避免跳过中间 delta）。
	 * - 若该会话已打开独立明细流（`options.hasOpenStream`），直接跳过实现双通道去重；
	 * - 发送请求进行中时忽略非 `done` 的 `idle` 状态抖动；
	 * - 收到 `kind === 'done'` 时按 `doneKey` 去重，并以 `markStale: true` + 边界游标续发本地队列。
	 */
	function handleUserSessionStatus(
		data: UserSessionStatusEvent,
		options?: { hasOpenStream?: boolean }
	): void {
		if (options?.hasOpenStream) {
			return
		}
		if (
			sendingMessageBySession.value[data.sessionId] &&
			data.status === 'idle' &&
			data.kind !== 'done'
		) {
			return
		}
		updateSessionInList(data.sessionId, (s) => ({
			...s,
			status: data.status,
			...(data.lastError !== undefined ? { lastError: data.lastError } : {}),
			...(data.updatedAt ? { updatedAt: data.updatedAt } : {})
		}))

		if (data.kind === 'done') {
			const doneKey =
				typeof data.seq === 'number'
					? data.epoch
						? `${data.epoch}:${data.seq}`
						: `seq:${data.seq}`
					: null
			const alreadyFlushed =
				doneKey !== null && processedDoneKeyBySession.get(data.sessionId) === doneKey
			if (doneKey !== null) {
				processedDoneKeyBySession.set(data.sessionId, doneKey)
			}
			if (!data.aborted && !alreadyFlushed) {
				flushNextQueuedMessage(data.sessionId, {
					markStale: true,
					boundaryEpoch: data.epoch ?? null,
					boundarySeq: data.seq
				})
			}
		}
	}

	/** 处理用户级 SSE 推送的会话标题更新事件 */
	function handleUserSessionTitle(data: UserSessionTitleEvent): void {
		if (!data.title) return
		updateSessionInList(data.sessionId, (s) => ({
			...s,
			title: data.title,
			...(data.updatedAt ? { updatedAt: data.updatedAt } : {})
		}))
	}

	/** 用户级 SSE 断线重连后，刷新包含“运行中且未持有独立明细流”会话的工作区列表以校正状态 */
	async function refreshWorkspacesWithActiveRuns(
		isStreamOpen?: (sessionId: string) => boolean
	): Promise<void> {
		const wsIds = new Set<string>()
		for (const [wsId, list] of Object.entries(sessionsByWorkspace.value)) {
			if (
				list.some((s) => {
					if (!isRunningStatus(s.status)) return false
					return isStreamOpen ? !isStreamOpen(s.id) : s.id !== activeSessionId.value
				})
			) {
				wsIds.add(wsId)
			}
		}
		if (wsIds.size === 0) return
		await Promise.allSettled([...wsIds].map((wsId) => loadSessionsForWorkspace(wsId)))
	}

	return {
		sessionsByWorkspace,
		activeSessions,
		activeSessionId,
		activeSession,
		activeMessages,
		activeQueue,
		activePendingQueue,
		activeHasMore,
		isActiveSessionLoaded,
		isActiveSessionBusy,
		hasActiveQueue,
		loadingSessions,
		loadingSessionsByWorkspace,
		showArchived,
		loadingMessages,
		loadingOlderMessages,
		creatingSession,
		sendingMessage,
		sendingMessageBySession,
		newSessionFocusTick,
		error,
		setUserContext,
		clearError,
		reset,
		loadSessionsForWorkspace,
		toggleShowArchived,
		renameSession,
		togglePinSession,
		archiveSession,
		unarchiveSession,
		bootstrapWorkspaces,
		selectWorkspace,
		selectSession,
		startNewSession,
		createSession,
		createSessionAndSend,
		loadSessionMessages,
		loadOlderMessages,
		enqueueMessage,
		updateQueuedMessage,
		removeQueuedMessage,
		sendQueuedNow,
		sendMessage,
		abortActiveSession,
		getResumeCursor,
		shouldKeepStreamAlive,
		handleSnapshot,
		handleStatus,
		handleAssistantDelta,
		handleThinkingDelta,
		handleToolStart,
		handleToolUpdate,
		handleToolEnd,
		handleQueue,
		handleTitle,
		handleError,
		handleDone,
		handleUserSessionStatus,
		handleUserSessionTitle,
		refreshWorkspacesWithActiveRuns
	}
})
