/**
 * 聊天运行时 Store（Pinia：`session-chat`）。
 *
 * 将单个会话的消息缓存、分页游标、加载态、发送锁、本地待发队列与 SSE 同步字段
 * 聚合在 `runtimeBySession[sessionId]` 单一实体对象内（DevTools 单节点一览无余）。
 *
 * 严格单向依赖：仅依赖 `useSessionCatalogStore` 与纯函数模块，对 `composables/` 零依赖。
 */
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { ApiError } from '../../../api/http.ts'
import * as sessionsApi from '../../../api/sessions.ts'
import type {
	ApprovalDecision,
	MessageAttachment,
	MessageBehavior,
	PendingApprovalItem,
	PermissionPreset,
	SessionMessagesPage,
	ThinkingLevel
} from '@/api/types.ts'
import { useSessionCatalogStore } from '../catalog/catalogStore.ts'
import {
	createEmptySessionRuntime,
	type DeltaKind,
	type QueuedMessageItem,
	type SessionRuntime
} from '../types.ts'
import { createId, DEFAULT_HISTORY_LIMIT, isRunningStatus } from '../utils.ts'
import { createDeltaBuffer } from './deltaBuffer.ts'
import {
	appendChunksToMessages,
	appendErrorAndStopStreaming,
	appendOptimisticUserMessage,
	appendToolStartPart,
	applyToolEndPart,
	endStreamingTail,
	getStreamingTail,
	mergeLatestHistoryPage,
	prependOlderHistoryPage
} from './messageOps.ts'

export const useSessionChatStore = defineStore('session-chat', () => {
	const catalogStore = useSessionCatalogStore()

	// ---- 行导向单会话聚合实体表 ----
	const runtimeBySession = ref<Record<string, SessionRuntime>>({})
	/** 各会话全量消息加载的递增竞态令牌，用于丢弃过期异步响应 */
	const loadTokenBySession = new Map<string, number>()

	/** 按 `sessionId` 分组的 rAF 合帧缓冲器（非响应式以保持帧合并性能） */
	const deltaBuffer = createDeltaBuffer((sessionId, chunks) => {
		appendChunksToMessages(ensureRuntime(sessionId).messages, chunks)
	})

	// ---- 运行时实体读写原语 ----

	function getRuntime(sessionId: string): SessionRuntime | undefined {
		return runtimeBySession.value[sessionId]
	}

	/** 获取（或惰性创建）指定会话的响应式运行时记录，始终返回 Vue Proxy 对象 */
	function ensureRuntime(sessionId: string): SessionRuntime {
		if (!runtimeBySession.value[sessionId]) {
			runtimeBySession.value[sessionId] = createEmptySessionRuntime()
		}
		return runtimeBySession.value[sessionId]!
	}

	function resetHistoryFields(runtime: SessionRuntime): void {
		runtime.messages = []
		runtime.hasMore = false
		runtime.nextBefore = null
		runtime.loaded = false
		runtime.loading = false
		runtime.loadingOlder = false
	}

	// ---- Computed 派生状态（全部基于 activeRuntime 单行派生） ----

	const activeRuntime = computed<SessionRuntime | null>(() => {
		const activeId = catalogStore.activeSessionId
		return activeId ? (runtimeBySession.value[activeId] ?? null) : null
	})

	const activeMessages = computed(() => activeRuntime.value?.messages ?? [])
	const activeHasMore = computed(() => activeRuntime.value?.hasMore ?? false)
	const isActiveSessionLoaded = computed(() => activeRuntime.value?.loaded ?? false)
	const loadingMessages = computed(() => activeRuntime.value?.loading ?? false)
	const loadingOlderMessages = computed(() => activeRuntime.value?.loadingOlder ?? false)
	const sendingMessage = computed(() => activeRuntime.value?.sending ?? false)
	const activePendingQueue = computed<QueuedMessageItem[]>(
		() => activeRuntime.value?.pendingQueue ?? []
	)
	const activePendingApprovals = computed<PendingApprovalItem[]>(
		() => activeRuntime.value?.pendingApprovals ?? []
	)
	const activeResolvingApprovalIds = computed<string[]>(
		() => activeRuntime.value?.resolvingApprovalIds ?? []
	)

	// ---- 状态查询与流式写入原语（供 realtime 编排层调用） ----

	function isSending(sessionId: string): boolean {
		return Boolean(runtimeBySession.value[sessionId]?.sending)
	}

	function hasStreamingTail(sessionId: string): boolean {
		return getStreamingTail(runtimeBySession.value[sessionId]?.messages) !== null
	}

	function queueDelta(sessionId: string, kind: DeltaKind, text: string): void {
		deltaBuffer.push(sessionId, kind, text)
	}

	function flushPendingDeltas(): void {
		deltaBuffer.flushAll()
	}

	function appendToolStart(
		sessionId: string,
		payload: { call_id: string; name: string; args: unknown }
	): void {
		deltaBuffer.flushSession(sessionId)
		appendToolStartPart(ensureRuntime(sessionId).messages, payload)
	}

	function completeToolCall(
		sessionId: string,
		payload: {
			call_id: string
			name: string
			is_error: boolean
			duration_ms: number | null
			result: unknown
		}
	): void {
		deltaBuffer.flushSession(sessionId)
		applyToolEndPart(ensureRuntime(sessionId).messages, payload)
	}

	function appendErrorPart(sessionId: string, message: string): void {
		deltaBuffer.flushSession(sessionId)
		appendErrorAndStopStreaming(ensureRuntime(sessionId).messages, message)
	}

	function endStreaming(
		sessionId: string,
		options?: { aborted?: boolean; provider?: string; model?: string }
	): void {
		deltaBuffer.flushSession(sessionId)
		endStreamingTail(runtimeBySession.value[sessionId]?.messages, options)
	}

	function reset(): void {
		deltaBuffer.clear()
		loadTokenBySession.clear()
		runtimeBySession.value = {}
	}

	// ---- 人工审批挂起列表与提交原语 ----

	function syncPendingApprovals(sessionId: string, items: PendingApprovalItem[]): number {
		const runtime = ensureRuntime(sessionId)
		runtime.pendingApprovals = [...items]
		const aliveIds = new Set(items.map((item) => item.approvalId))
		runtime.resolvingApprovalIds = runtime.resolvingApprovalIds.filter((id) => aliveIds.has(id))
		return runtime.pendingApprovals.length
	}

	function addPendingApproval(sessionId: string, item: PendingApprovalItem): number {
		const runtime = ensureRuntime(sessionId)
		if (runtime.pendingApprovals.some((entry) => entry.approvalId === item.approvalId)) {
			return runtime.pendingApprovals.length
		}
		runtime.pendingApprovals = [...runtime.pendingApprovals, item]
		return runtime.pendingApprovals.length
	}

	function resolvePendingApproval(sessionId: string, approvalId: string): number {
		const runtime = ensureRuntime(sessionId)
		runtime.pendingApprovals = runtime.pendingApprovals.filter(
			(entry) => entry.approvalId !== approvalId
		)
		runtime.resolvingApprovalIds = runtime.resolvingApprovalIds.filter((id) => id !== approvalId)
		return runtime.pendingApprovals.length
	}

	function clearPendingApprovals(sessionId: string): void {
		const runtime = runtimeBySession.value[sessionId]
		if (!runtime) return
		runtime.pendingApprovals = []
		runtime.resolvingApprovalIds = []
	}

	async function respondApproval(
		sessionId: string,
		approvalId: string,
		decision: ApprovalDecision
	): Promise<void> {
		const runtime = ensureRuntime(sessionId)
		if (runtime.resolvingApprovalIds.includes(approvalId)) {
			return
		}
		runtime.resolvingApprovalIds = [...runtime.resolvingApprovalIds, approvalId]
		if (catalogStore.activeSessionId === sessionId) {
			catalogStore.clearError()
		}
		try {
			await sessionsApi.respondSessionApproval(sessionId, approvalId, { decision })
			const remaining = resolvePendingApproval(sessionId, approvalId)
			catalogStore.patchSession(sessionId, { pendingApprovalCount: remaining })
		} catch (err) {
			if (err instanceof ApiError && err.status === 409) {
				const remaining = resolvePendingApproval(sessionId, approvalId)
				catalogStore.patchSession(sessionId, { pendingApprovalCount: remaining })
				return
			}
			const current = runtimeBySession.value[sessionId]
			if (current) {
				current.resolvingApprovalIds = current.resolvingApprovalIds.filter(
					(id) => id !== approvalId
				)
			}
			if (catalogStore.activeSessionId === sessionId) {
				catalogStore.setError(err instanceof Error ? err.message : '提交审批结果失败')
			}
			throw err
		}
	}

	// ---- 历史消息加载与分页 ----

	/**
	 * 拉取指定会话最新一页（`DEFAULT_HISTORY_LIMIT` 条）历史消息。
	 *
	 * 常见触发时机：
	 * - 首次切入尚未加载过的会话（默认静默跳过已加载会话）；
	 * - 切回 `cacheState === 'stale'` 的会话（`force: true`）；
	 * - 实时流 `snapshot` / `status` / `done` 发现漏帧或不可续传时补拉权威 JSONL 历史（`force: true, preserveStreaming: false`）。
	 *
	 * 核心并发与一致性保障：
	 * 1. **竞态令牌（`loadTokenBySession`）**：每次请求递增令牌，返回 / 报错 / 收尾时比对令牌，丢弃过期响应或 `reset()` 后的残余回调；
	 * 2. **静默刷新保护**：仅在首次未加载（`!runtime.loaded`）时开启 `loading`，避免后台补拉时 UI 闪烁回加载态；
	 * 3. **先刷缓冲再合并**：合入服务端历史前先 `flushSession`，防止仍在 rAF 缓冲中的流式增量丢失或乱序；
	 * 4. **幽灵流式气泡防护**：仅在调用方允许且会话当前仍处于运行态时，才保留本地尚未落盘的 `streaming: true` 尾消息。
	 *
	 * @param sessionId 目标会话 ID
	 * @param options
	 * @param options.force 为 `true` 时忽略 `runtime.loaded` 缓存强制重拉
	 * @param options.preserveStreaming 是否允许保留本地流式尾消息（默认 `true`；权威同步场景传 `false`）
	 */
	async function loadSessionMessages(
		sessionId: string,
		options?: { force?: boolean; preserveStreaming?: boolean }
	): Promise<void> {
		const runtime = ensureRuntime(sessionId)
		// 非强制模式下，已完成过首次加载的会话直接复用本地缓存
		if (!options?.force && runtime.loaded) {
			return
		}

		// 为本次请求签发递增令牌，后续跨 await 阶段均以它判定自己是否仍是最新请求
		const token = (loadTokenBySession.get(sessionId) ?? 0) + 1
		loadTokenBySession.set(sessionId, token)

		// 仅首次空态加载显示 loading 指示器；强制重拉时保持现有消息画面避免闪烁
		if (!runtime.loaded) {
			runtime.loading = true
		}

		try {
			const page = await sessionsApi.getSessionMessages(sessionId, {
				limit: DEFAULT_HISTORY_LIMIT
			})
			// 期间可能已发起新的加载请求或执行了 reset()，丢弃过期结果避免覆盖新状态
			if (loadTokenBySession.get(sessionId) !== token) {
				return
			}

			// 合并前先刷出该会话挂起在 rAF 缓冲里的增量，确保本地流式尾消息内容完整
			deltaBuffer.flushSession(sessionId)
			// 跨 await 后重新获取最新的响应式 Proxy 引用
			const current = ensureRuntime(sessionId)
			// 双重条件守卫：只有调用方未显式禁用且会话仍在运行中时，才保留本地流式尾消息（防幽灵气泡）
			const canPreserveStreaming =
				options?.preserveStreaming !== false && catalogStore.isRunning(sessionId)
			current.messages = mergeLatestHistoryPage(
				current.messages,
				page.items,
				canPreserveStreaming
			)
			// 同步更新向上翻页游标与已加载标记
			current.hasMore = page.hasMore
			current.nextBefore = page.nextBefore
			current.loaded = true
		} catch (err) {
			// 仅当请求仍是最新且目标会话仍处于当前视图时才上报错误，避免后台/过期请求误弹错误条
			if (
				loadTokenBySession.get(sessionId) === token &&
				catalogStore.activeSessionId === sessionId
			) {
				catalogStore.setError(err instanceof Error ? err.message : '加载历史消息失败')
			}
		} finally {
			// 仅由最新请求负责关闭 loading，防止被旧请求提前解除新请求的加载状态
			if (loadTokenBySession.get(sessionId) === token) {
				const current = runtimeBySession.value[sessionId]
				if (current) {
					current.loading = false
				}
			}
		}
	}

	/** 校验并解析向上翻页请求参数；不可翻页时返回 `null`，游标缺失时顺带修正 `hasMore` */
	function resolveOlderPageRequest(
		sessionId?: string
	): { sessionId: string; before: string } | null {
		const sid = sessionId ?? catalogStore.activeSessionId
		if (!sid) return null

		const runtime = runtimeBySession.value[sid]
		if (!runtime || runtime.loadingOlder || !runtime.hasMore) {
			return null
		}
		if (!runtime.nextBefore) {
			runtime.hasMore = false
			return null
		}
		return { sessionId: sid, before: runtime.nextBefore }
	}

	/** 合并服务端返回的更早消息页并推进翻页游标；若后端返回重复游标则停止继续翻页 */
	function applyOlderMessagesPage(
		sessionId: string,
		before: string,
		page: SessionMessagesPage
	): boolean {
		const current = runtimeBySession.value[sessionId]
		if (!current?.loaded) {
			return false
		}
		current.messages = prependOlderHistoryPage(current.messages, page.items)
		const nextBefore = page.nextBefore
		const hasNextPage = Boolean(page.hasMore && nextBefore && nextBefore !== before)
		current.hasMore = hasNextPage
		current.nextBefore = hasNextPage ? nextBefore : null
		return true
	}

	/**
	 * 基于 `nextBefore` 游标向上翻页加载更早的历史消息并按 ID 去重合并。
	 * 若后端返回相同的 `nextBefore` 游标则停止翻页，防止无限循环请求。
	 */
	async function loadOlderMessages(sessionId?: string): Promise<boolean> {
		const request = resolveOlderPageRequest(sessionId)
		if (!request) return false

		const runtime = runtimeBySession.value[request.sessionId]
		if (!runtime) return false

		runtime.loadingOlder = true
		try {
			const page = await sessionsApi.getSessionMessages(request.sessionId, {
				limit: DEFAULT_HISTORY_LIMIT,
				before: request.before
			})
			return applyOlderMessagesPage(request.sessionId, request.before, page)
		} catch (err) {
			if (catalogStore.activeSessionId === request.sessionId) {
				catalogStore.setError(err instanceof Error ? err.message : '加载更早消息失败')
			}
			return false
		} finally {
			const current = runtimeBySession.value[request.sessionId]
			if (current) {
				current.loadingOlder = false
			}
		}
	}

	// ---- 活跃会话切换协调（flush: 'sync' 确保早于 useSessionEvents pre watcher 执行） ----

	/** 切回已停止运行的 `stale` 会话：丢弃旧缓存与旧游标，直接全量重拉权威历史 */
	function reloadStaleIdleSession(sessionId: string): void {
		const runtime = runtimeBySession.value[sessionId]
		if (!runtime) return
		resetHistoryFields(runtime)
		runtime.cursor = null
		runtime.cacheState = 'fresh'
		void loadSessionMessages(sessionId, { force: true, preserveStreaming: false })
	}

	/** 切回仍在运行中的 `stale` 会话：清空旧缓存但保留边界游标续传，待本轮结束后重拉权威历史 */
	function reloadStaleRunningSession(sessionId: string): void {
		const runtime = runtimeBySession.value[sessionId]
		if (!runtime) return
		resetHistoryFields(runtime)
		runtime.cacheState = 'reload_on_done'
		void loadSessionMessages(sessionId, { force: true, preserveStreaming: true })
	}

	function handleActiveSessionChange(nextId: string | null): void {
		flushPendingDeltas()
		if (!nextId) {
			return
		}

		if (runtimeBySession.value[nextId]?.cacheState === 'stale') {
			if (catalogStore.isRunning(nextId)) {
				reloadStaleRunningSession(nextId)
			} else {
				reloadStaleIdleSession(nextId)
			}
			return
		}

		void loadSessionMessages(nextId)
	}

	watch(() => catalogStore.activeSessionId, handleActiveSessionChange, { flush: 'sync' })

	// ---- 消息发送与中止 ----

	/** 执行发送前的本地乐观更新：非 `stale` 会话追加用户气泡，会话状态乐观切为 `starting` */
	function applyOptimisticSend(
		sessionId: string,
		currentStatus: string,
		text: string,
		behavior: MessageBehavior,
		attachments?: MessageAttachment[]
	): void {
		const runtime = runtimeBySession.value[sessionId]
		if (runtime && runtime.cacheState !== 'stale') {
			deltaBuffer.flushSession(sessionId)
			appendOptimisticUserMessage(runtime.messages, text, behavior, undefined, undefined, attachments)
		}
		catalogStore.patchSession(sessionId, {
			status: currentStatus === 'running' ? 'running' : 'starting',
			lastError: null
		})
	}

	/** 处理发送请求失败：上报错误（若为活跃会话）、写入错误气泡（非 `stale`）并回写 `failed` 状态 */
	function handleSendFailure(sessionId: string, err: unknown): void {
		const msg = err instanceof Error ? err.message : '发送消息失败'
		if (catalogStore.activeSessionId === sessionId) {
			catalogStore.setError(msg)
		}
		const current = runtimeBySession.value[sessionId]
		if (current && current.cacheState !== 'stale') {
			appendErrorPart(sessionId, msg)
		}
		catalogStore.patchSession(sessionId, {
			status: 'failed',
			lastError: msg
		})
	}

	/**
	 * 发送消息到指定（或当前）会话。
	 * 按会话加锁（`runtime.sending`），避免并发重复发送。
	 */
	async function sendMessage(
		text: string,
		behavior: MessageBehavior = 'new',
		sessionId?: string,
		attachments?: MessageAttachment[]
	): Promise<void> {
		const session = sessionId ? catalogStore.findById(sessionId) : catalogStore.activeSession
		const trimmed = text.trim()
		const attachmentList = attachments ?? []
		if (!session || (!trimmed && attachmentList.length === 0)) return

		const runtime = ensureRuntime(session.id)
		if (runtime.sending) return

		if (catalogStore.activeSessionId === session.id) {
			catalogStore.clearError()
		}
		runtime.sending = true
		applyOptimisticSend(session.id, session.status, trimmed, behavior, attachmentList)

		try {
			await sessionsApi.sendMessage(session.id, {
				text: trimmed,
				...(attachmentList.length > 0
					? { attachmentIds: attachmentList.map((item) => item.id) }
					: {}),
				behavior,
				clientMessageId: createId()
			})
		} catch (err) {
			handleSendFailure(session.id, err)
			throw err
		} finally {
			const current = runtimeBySession.value[session.id]
			if (current) {
				current.sending = false
			}
		}
	}

	/** 创建新会话并立即发送首条消息（先初始化空运行时再激活，避免多余 GET 历史请求） */
	async function createSessionAndSend(
		text: string,
		options?: {
			workspaceId?: string
			modelId?: string
			thinking?: ThinkingLevel | null
			permissionPreset?: PermissionPreset
			attachments?: MessageAttachment[]
		}
	) {
		const trimmed = text.trim()
		const attachmentList = options?.attachments ?? []
		if ((!trimmed && attachmentList.length === 0) || catalogStore.creatingSession) {
			return null
		}

		const created = await catalogStore.createSession(undefined, options?.workspaceId, {
			activate: false,
			modelId: options?.modelId,
			thinking: options?.thinking,
			permissionPreset: options?.permissionPreset
		})
		if (!created) {
			return null
		}

		runtimeBySession.value[created.id] = createEmptySessionRuntime(true)
		catalogStore.selectSession(created.id, created.workspaceId)
		await sendMessage(trimmed, 'new', created.id, attachmentList)
		return created
	}

	/** 中止当前活跃会话正在进行的执行 */
	async function abortActiveSession(): Promise<void> {
		const session = catalogStore.activeSession
		if (!session) return
		catalogStore.clearError()
		try {
			await sessionsApi.abortSession(session.id)
		} catch (err) {
			catalogStore.setError(err instanceof Error ? err.message : '停止会话失败')
		}
	}

	// ---- 客户端本地待发送排队操作 ----

	function enqueueMessage(
		text: string,
		sessionId?: string,
		attachments?: MessageAttachment[]
	): QueuedMessageItem | null {
		const trimmed = text.trim()
		const attachmentList = attachments ?? []
		const sid = sessionId ?? catalogStore.activeSessionId
		if (!sid || (!trimmed && attachmentList.length === 0)) return null

		const item: QueuedMessageItem = {
			id: createId(),
			text: trimmed,
			...(attachmentList.length > 0 ? { attachments: attachmentList } : {}),
			createdAt: new Date().toISOString()
		}
		const runtime = ensureRuntime(sid)
		runtime.pendingQueue = [...runtime.pendingQueue, item]
		return item
	}

	function updateQueuedMessage(itemId: string, text: string, sessionId?: string): void {
		const trimmed = text.trim()
		const sid = sessionId ?? catalogStore.activeSessionId
		if (!sid) return

		const runtime = runtimeBySession.value[sid]
		if (!runtime) return
		const target = runtime.pendingQueue.find((item) => item.id === itemId)
		if (!target) return
		if (!trimmed && (!target.attachments || target.attachments.length === 0)) return
		runtime.pendingQueue = runtime.pendingQueue.map((item) =>
			item.id === itemId ? { ...item, text: trimmed } : item
		)
	}

	function removeQueuedMessage(itemId: string, sessionId?: string): void {
		const sid = sessionId ?? catalogStore.activeSessionId
		if (!sid) return

		const runtime = runtimeBySession.value[sid]
		if (!runtime) return
		runtime.pendingQueue = runtime.pendingQueue.filter((item) => item.id !== itemId)
	}

	/** 立即发送本地队列中的指定消息：目标会话运行中时走 `steer`，否则走 `new` */
	async function sendQueuedNow(itemId: string, sessionId?: string): Promise<void> {
		const sid = sessionId ?? catalogStore.activeSessionId
		if (!sid) return

		const runtime = runtimeBySession.value[sid]
		const item = runtime?.pendingQueue.find((entry) => entry.id === itemId)
		if (!runtime || !item) return

		const target = catalogStore.findById(sid)
		const behavior: MessageBehavior = isRunningStatus(target?.status) ? 'steer' : 'new'

		runtime.pendingQueue = runtime.pendingQueue.filter((entry) => entry.id !== itemId)
		await sendMessage(item.text, behavior, sid, item.attachments)
	}

	/** 弹出并自动发送指定会话本地排队中的下一条消息 */
	function flushNextQueuedMessage(sessionId: string): void {
		const runtime = runtimeBySession.value[sessionId]
		if (!runtime || runtime.pendingQueue.length === 0) return

		const [next, ...rest] = runtime.pendingQueue
		runtime.pendingQueue = rest
		if (!next) return

		void sendMessage(next.text, 'new', sessionId, next.attachments).catch(() => {
			// 错误状态已由 sendMessage 写入 catalogStore.error
		})
	}

	return {
		runtimeBySession,
		activeMessages,
		activeHasMore,
		isActiveSessionLoaded,
		loadingMessages,
		loadingOlderMessages,
		sendingMessage,
		activePendingQueue,
		activePendingApprovals,
		activeResolvingApprovalIds,
		getRuntime,
		ensureRuntime,
		isSending,
		hasStreamingTail,
		queueDelta,
		flushPendingDeltas,
		appendToolStart,
		completeToolCall,
		appendErrorPart,
		endStreaming,
		syncPendingApprovals,
		addPendingApproval,
		resolvePendingApproval,
		clearPendingApprovals,
		respondApproval,
		loadSessionMessages,
		loadOlderMessages,
		sendMessage,
		createSessionAndSend,
		abortActiveSession,
		enqueueMessage,
		updateQueuedMessage,
		removeQueuedMessage,
		sendQueuedNow,
		flushNextQueuedMessage,
		reset
	}
})
