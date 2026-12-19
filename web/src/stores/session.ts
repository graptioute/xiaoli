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
} from '@/api/types.ts'
import { useWorkspaceStore } from './workspace.ts'

const DEFAULT_HISTORY_LIMIT = 50

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export const useSessionStore = defineStore('session', () => {
  const workspaceStore = useWorkspaceStore()

  const sessionsByWorkspace = ref<Record<string, SessionView[]>>({})
  const activeSessionId = ref<string | null>(null)
  const messagesBySession = ref<Record<string, ChatMessage[]>>({})
  const lastSeqBySession = ref<Record<string, number>>({})
  const queueStateBySession = ref<Record<string, QueueState>>({})
  const hasMoreBySession = ref<Record<string, boolean>>({})
  const nextBeforeBySession = ref<Record<string, string | null>>({})
  const loadedSessions = ref<Record<string, boolean>>({})

  const loadingSessions = ref(false)
  const loadingSessionsByWorkspace = ref<Record<string, boolean>>({})
  const showArchived = ref(false)
  const loadingMessages = ref(false)
  const loadingOlderMessages = ref(false)
  const sendingMessage = ref(false)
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
      streaming: true,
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

  function acceptSeq(sessionId: string, seq: number): boolean {
    const prev = lastSeqBySession.value[sessionId] ?? 0
    if (seq <= prev) {
      return false
    }
    lastSeqBySession.value[sessionId] = seq
    return true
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
    () => activeSessions.value.find((s) => s.id === activeSessionId.value) ?? null,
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

  const activeHasMore = computed(() =>
    activeSessionId.value ? Boolean(hasMoreBySession.value[activeSessionId.value]) : false,
  )

  const isActiveSessionLoaded = computed(() =>
    activeSessionId.value ? Boolean(loadedSessions.value[activeSessionId.value]) : false,
  )

  const isActiveSessionBusy = computed(() => {
    const status = activeSession.value?.status
    return status === 'running' || status === 'starting'
  })

  const hasActiveQueue = computed(
    () => activeQueue.value.steering.length > 0 || activeQueue.value.followUp.length > 0,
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
    messagesBySession.value = {}
    lastSeqBySession.value = {}
    queueStateBySession.value = {}
    hasMoreBySession.value = {}
    nextBeforeBySession.value = {}
    loadedSessions.value = {}
    loadingMessages.value = false
    loadingOlderMessages.value = false
    sendingMessage.value = false
    error.value = null
  }

  async function loadSessionMessages(
    sessionId: string,
    options?: { force?: boolean },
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
        limit: DEFAULT_HISTORY_LIMIT,
      })
      if (loadTokenBySession.get(sessionId) !== token) {
        return
      }

      const existing = messagesBySession.value[sessionId] ?? []
      const tail = existing[existing.length - 1]
      if (tail && tail.role === 'assistant' && tail.streaming) {
        const seenIds = new Set(page.messages.map((m) => m.id))
        const nextList = seenIds.has(tail.id) ? [...page.messages] : [...page.messages, tail]
        messagesBySession.value[sessionId] = nextList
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

  async function loadOlderMessages(sessionId?: string): Promise<void> {
    const sid = sessionId ?? activeSessionId.value
    if (!sid || loadingOlderMessages.value || !hasMoreBySession.value[sid]) {
      return
    }
    const before = nextBeforeBySession.value[sid]
    if (!before) {
      return
    }

    loadingOlderMessages.value = true
    try {
      const page = await sessionsApi.getSessionMessages(sid, {
        limit: DEFAULT_HISTORY_LIMIT,
        before,
      })
      const existing = messagesBySession.value[sid] ?? []
      const existingIds = new Set(existing.map((m) => m.id))
      const older = page.messages.filter((m) => !existingIds.has(m.id))
      messagesBySession.value[sid] = [...older, ...existing]
      hasMoreBySession.value[sid] = page.hasMore
      nextBeforeBySession.value[sid] = page.nextBefore
    } catch (err) {
      if (activeSessionId.value === sid) {
        error.value = err instanceof Error ? err.message : '加载更早消息失败'
      }
    } finally {
      loadingOlderMessages.value = false
    }
  }

  async function loadSessionsForWorkspace(workspaceId: string): Promise<SessionView[]> {
    loadingSessionsByWorkspace.value = {
      ...loadingSessionsByWorkspace.value,
      [workspaceId]: true,
    }
    try {
      const sessions = await sessionsApi.listSessions(workspaceId, {
        archived: showArchived.value ? 'include' : 'exclude',
      })
      sessionsByWorkspace.value[workspaceId] = sessions
      return sessions
    } finally {
      loadingSessionsByWorkspace.value = {
        ...loadingSessionsByWorkspace.value,
        [workspaceId]: false,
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
        pinned: !current.pinnedAt,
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

      await Promise.allSettled(list.map((w) => loadSessionsForWorkspace(w.id)))

      const stillExists = list.some((w) => w.id === workspaceStore.activeWorkspaceId)
      const firstWithSessions = list.find(
        (w) => (sessionsByWorkspace.value[w.id]?.length ?? 0) > 0,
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
    const resolvedWsId = workspaceId ?? findWorkspaceIdForSession(sessionId)
    if (resolvedWsId && resolvedWsId !== workspaceStore.activeWorkspaceId) {
      workspaceStore.setActiveWorkspace(resolvedWsId)
    }
    activeSessionId.value = sessionId
    error.value = null
    loadingMessages.value = !loadedSessions.value[sessionId]
    void loadSessionMessages(sessionId)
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

  async function sendMessage(
    text: string,
    behavior: MessageBehavior = 'new',
  ): Promise<void> {
    const session = activeSession.value
    const trimmed = text.trim()
    if (!session || !trimmed) return

    error.value = null
    sendingMessage.value = true

    const list = messagesBySession.value[session.id] ?? []
    messagesBySession.value[session.id] = list
    list.push({
      id: createId(),
      role: 'user',
      createdAt: new Date().toISOString(),
      text: trimmed,
      behavior,
    })

    updateSessionInList(session.id, (s) => ({
      ...s,
      status: s.status === 'running' ? 'running' : 'starting',
      lastError: null,
    }))

    try {
      await sessionsApi.sendMessage(session.id, {
        text: trimmed,
        behavior,
        clientMessageId: createId(),
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : '发送消息失败'
      error.value = msg
      const assistant = findOrCreateStreamingAssistant(session.id)
      assistant.parts?.push({ type: 'error', message: msg })
      assistant.streaming = false
      updateSessionInList(session.id, (s) => ({
        ...s,
        status: 'failed',
        lastError: msg,
      }))
      throw err
    } finally {
      sendingMessage.value = false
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
    updateSessionInList(data.sessionId, (s) => ({
      ...s,
      status: data.status,
      model: data.model,
      thinking: data.thinking,
    }))
    const prevSeq = lastSeqBySession.value[data.sessionId] ?? 0
    if (data.latestSeq < prevSeq) {
      lastSeqBySession.value[data.sessionId] = data.latestSeq
    }
    if (
      loadedSessions.value[data.sessionId] &&
      data.latestSeq > prevSeq &&
      data.status !== 'running'
    ) {
      void loadSessionMessages(data.sessionId, { force: true })
    }
  }

  function handleStatus(data: { sessionId: string; seq?: number; state: string }): void {
    if (typeof data.seq === 'number' && !acceptSeq(data.sessionId, data.seq)) {
      return
    }
    updateSessionInList(data.sessionId, (s) => ({
      ...s,
      status: data.state,
    }))
    if (data.state === 'idle' || data.state === 'interrupted' || data.state === 'failed') {
      const list = messagesBySession.value[data.sessionId]
      const last = list?.[list.length - 1]
      if (last && last.role === 'assistant' && last.streaming) {
        last.streaming = false
      }
    }
  }

  function handleAssistantDelta(sessionId: string, seq: number, text: string): void {
    if (!acceptSeq(sessionId, seq)) return
    const msg = findOrCreateStreamingAssistant(sessionId)
    const parts = msg.parts!
    const tail = parts[parts.length - 1]
    if (tail && tail.type === 'text') {
      tail.text += text
    } else {
      parts.push({ type: 'text', text })
    }
  }

  function handleThinkingDelta(sessionId: string, seq: number, text: string): void {
    if (!acceptSeq(sessionId, seq)) return
    const msg = findOrCreateStreamingAssistant(sessionId)
    const parts = msg.parts!
    const tail = parts[parts.length - 1]
    if (tail && tail.type === 'thinking') {
      tail.text += text
    } else {
      parts.push({ type: 'thinking', text })
    }
  }

  function handleToolStart(
    sessionId: string,
    seq: number,
    payload: { call_id: string; name: string; args: unknown },
  ): void {
    if (!acceptSeq(sessionId, seq)) return
    const msg = findOrCreateStreamingAssistant(sessionId)
    const parts = msg.parts!
    parts.push({
      type: 'tool',
      callId: payload.call_id,
      name: payload.name,
      args: payload.args,
      status: 'running',
      durationMs: null,
      result: null,
    })
  }

  function handleToolUpdate(
    sessionId: string,
    seq: number,
    _payload: { call_id: string; name: string },
  ): void {
    acceptSeq(sessionId, seq)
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
  ): void {
    if (!acceptSeq(sessionId, seq)) return
    const msg = findOrCreateStreamingAssistant(sessionId)
    const parts = msg.parts!
    const target = [...parts]
      .reverse()
      .find(
        (p): p is Extract<AssistantPart, { type: 'tool' }> =>
          p.type === 'tool' && p.callId === payload.call_id,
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
        result: payload.result,
      })
    }
  }

  function handleQueue(
    sessionId: string,
    seq: number,
    payload: { steering: string[]; follow_up: string[] },
  ): void {
    if (!acceptSeq(sessionId, seq)) return
    queueStateBySession.value[sessionId] = {
      steering: payload.steering,
      followUp: payload.follow_up,
    }
  }

  function handleTitle(sessionId: string, seq: number, payload: { title?: string }): void {
    if (!acceptSeq(sessionId, seq)) return
    if (payload.title) {
      updateSessionInList(sessionId, (s) => ({ ...s, title: payload.title! }))
    }
  }

  function handleError(
    sessionId: string,
    seq: number,
    payload: { message: string; retryable?: boolean },
  ): void {
    if (!acceptSeq(sessionId, seq)) return
    const msg = findOrCreateStreamingAssistant(sessionId)
    msg.parts!.push({ type: 'error', message: payload.message })
    msg.streaming = false
    updateSessionInList(sessionId, (s) => ({
      ...s,
      status: 'failed',
      lastError: payload.message,
    }))
  }

  function handleDone(sessionId: string, seq: number, payload: { aborted?: boolean }): void {
    if (!acceptSeq(sessionId, seq)) return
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
      status: 'idle',
    }))
  }

  return {
    sessionsByWorkspace,
    activeSessions,
    activeSessionId,
    activeSession,
    activeMessages,
    activeQueue,
    activeHasMore,
    isActiveSessionLoaded,
    isActiveSessionBusy,
    hasActiveQueue,
    loadingSessions,
    loadingSessionsByWorkspace,
    showArchived,
    loadingMessages,
    loadingOlderMessages,
    sendingMessage,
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
    createSession,
    loadSessionMessages,
    loadOlderMessages,
    sendMessage,
    abortActiveSession,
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
  }
})
