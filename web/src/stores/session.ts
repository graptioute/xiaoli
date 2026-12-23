import {defineStore} from 'pinia'
import {computed, ref} from 'vue'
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
import {useWorkspaceStore} from './workspace.ts'

const DEFAULT_HISTORY_LIMIT = 10

function createId(): string {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID()
	}
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export type QueuedMessageItem = {
	id: string
	text: string
	createdAt: string
}

export const useSessionStore = defineStore('session', () => {
	const workspaceStore = useWorkspaceStore()

	const sessionsByWorkspace = ref<Record<string, SessionView[]>>({})
	const activeSessionId = ref<string | null>(null)
	const messagesBySession = ref<Record<string, ChatMessage[]>>({})
	const streamCursorBySession = new Map<string, { epoch: string | null; seq: number }>()
	const processedDoneKeyBySession = new Map<string, string>()
	const staleSessions = new Set<string>()
	const needsHistorySyncOnDone = new Set<string>()
	const queueStateBySession = ref<Record<string, QueueState>>({})
	const pendingQueueBySession = ref<Record<string, QueuedMessageItem[]>>({})
	const hasMoreBySession = ref<Record<string, boolean>>({})
	const nextBeforeBySession = ref<Record<string, string | null>>({})
	const loadedSessions = ref<Record<string, boolean>>({})

	const loadingSessions = ref(false)
	const loadingSessionsByWorkspace = ref<Record<string, boolean>>({})
	const showArchived = ref(false)
	const loadingMessages = ref(false)
	const loadingOlderMessagesBySession = ref<Record<string, boolean>>({})
	const creatingSession = ref(false)
	const sendingMessageBySession = ref<Record<string, boolean>>({})
	const newSessionFocusTick = ref(0)
	const error = ref<string | null>(null)

	let currentUserId: string | null = null
	const loadTokenBySession = new Map<string, number>()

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

	type PendingDelta = {
		kind: 'thinking' | 'text'
		text: string
	}
	const pendingDeltas = new Map<string, PendingDelta>()
	let deltaFlushRaf: number | null = null

	function cancelDeltaFlush(): void {
		if (deltaFlushRaf !== null && typeof window !== 'undefined') {
			window.cancelAnimationFrame(deltaFlushRaf)
		}
		deltaFlushRaf = null
	}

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

	function queueDelta(sessionId: string, kind: 'thinking' | 'text', text: string): void {
		if (!text) return
		const existing = pendingDeltas.get(sessionId)
		if (existing && existing.kind !== kind) {
			flushPendingDelta(sessionId)
		}
		// Apply the first chunk of a new part synchronously so UI responds with 0ms latency.
		const list = messagesBySession.value[sessionId]
		const last = list?.[list.length - 1]
		const tail =
			last && last.role === 'assistant' && last.streaming
				? last.parts?.[last.parts.length - 1]
				: undefined
		if (!tail || tail.type !== kind) {
			flushPendingDelta(sessionId)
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

	function isRunningStatus(status: string | null | undefined): boolean {
		return status === 'running' || status === 'starting'
	}

	function shouldKeepStreamAlive(sessionId: string): boolean {
		if (sendingMessageBySession.value[sessionId]) {
			return true
		}
		return isRunningStatus(findSessionById(sessionId)?.status)
	}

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

	function findWorkspaceIdForSession(sessionId: string): string | null {
		for (const [wsId, list] of Object.entries(sessionsByWorkspace.value)) {
			if (list.some((s) => s.id === sessionId)) {
				return wsId
			}
		}
		return null
	}

	const activeSessions = computed(() => {
		if (!workspaceStore.activeWorkspaceId) return []
		return sessionsByWorkspace.value[workspaceStore.activeWorkspaceId] ?? []
	})

	const activeSession = computed(
		() => activeSessions.value.find((s) => s.id === activeSessionId.value) ?? null
	)

	const activeMessages = computed(() => {
		if (!activeSessionId.value) return []
		return messagesBySession.value[activeSessionId.value] ?? []
	})

	const activeQueue = computed<QueueState>(() => {
		if (!activeSessionId.value) {
			return { steering: [], followUp: [] }
		}
		return queueStateBySession.value[activeSessionId.value] ?? { steering: [], followUp: [] }
	})

	const activePendingQueue = computed<QueuedMessageItem[]>(() => {
		if (!activeSessionId.value) return []
		return pendingQueueBySession.value[activeSessionId.value] ?? []
	})

	const activeHasMore = computed(() =>
		activeSessionId.value ? Boolean(hasMoreBySession.value[activeSessionId.value]) : false
	)

	const isActiveSessionLoaded = computed(() =>
		activeSessionId.value ? Boolean(loadedSessions.value[activeSessionId.value]) : false
	)

	const loadingOlderMessages = computed(() =>
		activeSessionId.value ? Boolean(loadingOlderMessagesBySession.value[activeSessionId.value]) : false
	)

	const sendingMessage = computed(() =>
		activeSessionId.value ? Boolean(sendingMessageBySession.value[activeSessionId.value]) : false
	)

	const isActiveSessionBusy = computed(() => isRunningStatus(activeSession.value?.status))

	const hasActiveQueue = computed(
		() => activeQueue.value.steering.length > 0 || activeQueue.value.followUp.length > 0
	)

	function setUserContext(userId: string): void {
		if (currentUserId === userId) return
		currentUserId = userId
	}

	function clearError(): void {
		error.value = null
	}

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

	function findSessionById(sessionId: string): SessionView | null {
		for (const list of Object.values(sessionsByWorkspace.value)) {
			const found = list.find((s) => s.id === sessionId)
			if (found) return found
		}
		return null
	}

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

	function removeQueuedMessage(itemId: string, sessionId?: string): void {
		const sid = sessionId ?? activeSessionId.value
		if (!sid) return

		const prev = pendingQueueBySession.value[sid]
		if (!prev) return
		pendingQueueBySession.value[sid] = prev.filter((item) => item.id !== itemId)
	}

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

	// ---- SSE event handlers ----

	function handleSnapshot(data: SseSnapshotData): void {
		const prevSession = findSessionById(data.sessionId)
		const prevCursor = streamCursorBySession.get(data.sessionId)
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

	function handleAssistantDelta(
		sessionId: string,
		seq: number,
		text: string,
		epoch?: string
	): void {
		if (!acceptSeq(sessionId, seq, epoch)) return
		queueDelta(sessionId, 'text', text)
	}

	function handleThinkingDelta(
		sessionId: string,
		seq: number,
		text: string,
		epoch?: string
	): void {
		if (!acceptSeq(sessionId, seq, epoch)) return
		queueDelta(sessionId, 'thinking', text)
	}

	function handleToolStart(
		sessionId: string,
		seq: number,
		payload: { call_id: string; name: string; args: unknown },
		epoch?: string
	): void {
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

	function handleToolUpdate(
		sessionId: string,
		seq: number,
		_payload: { call_id: string; name: string },
		epoch?: string
	): void {
		acceptSeq(sessionId, seq, epoch)
	}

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

		if (!payload.aborted && !alreadyFlushed) {
			flushNextQueuedMessage(sessionId, {
				markStale: false
			})
		}
	}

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

	function handleUserSessionTitle(data: UserSessionTitleEvent): void {
		if (!data.title) return
		updateSessionInList(data.sessionId, (s) => ({
			...s,
			title: data.title,
			...(data.updatedAt ? { updatedAt: data.updatedAt } : {})
		}))
	}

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
