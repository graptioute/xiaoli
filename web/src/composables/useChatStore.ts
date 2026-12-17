import { computed, ref } from 'vue'
import * as sessionsApi from '../api/sessions.ts'
import * as workspacesApi from '../api/workspaces.ts'
import type { CreateWorkspaceInput } from '../api/workspaces.ts'
import type {
  AssistantPart,
  ChatMessage,
  MessageBehavior,
  QueueState,
  SessionView,
  SseSnapshotData,
  WorkspaceView,
} from '../api/types.ts'

const DEFAULT_HISTORY_LIMIT = 50

const workspaces = ref<WorkspaceView[]>([])
const activeWorkspaceId = ref<string | null>(null)
const sessionsByWorkspace = ref<Record<string, SessionView[]>>({})
const activeSessionId = ref<string | null>(null)
const messagesBySession = ref<Record<string, ChatMessage[]>>({})
const lastSeqBySession = ref<Record<string, number>>({})
const queueStateBySession = ref<Record<string, QueueState>>({})
const hasMoreBySession = ref<Record<string, boolean>>({})
const nextBeforeBySession = ref<Record<string, string | null>>({})
const loadedSessions = ref<Record<string, boolean>>({})

const loadingWorkspaces = ref(false)
const loadingSessions = ref(false)
const loadingMessages = ref(false)
const loadingOlderMessages = ref(false)
const sendingMessage = ref(false)
const chatError = ref<string | null>(null)

let currentUserId: string | null = null
const loadTokenBySession = new Map<string, number>()

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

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

export function useChatStore() {
  const activeWorkspace = computed(
    () => workspaces.value.find((w) => w.id === activeWorkspaceId.value) ?? null,
  )

  const activeSessions = computed(() => {
    if (!activeWorkspaceId.value) return []
    return sessionsByWorkspace.value[activeWorkspaceId.value] ?? []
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

  function setUserContext(userId: string): void {
    if (currentUserId === userId) return
    currentUserId = userId
  }

  function resetAll(): void {
    currentUserId = null
    loadTokenBySession.clear()
    workspaces.value = []
    activeWorkspaceId.value = null
    sessionsByWorkspace.value = {}
    activeSessionId.value = null
    messagesBySession.value = {}
    lastSeqBySession.value = {}
    queueStateBySession.value = {}
    hasMoreBySession.value = {}
    nextBeforeBySession.value = {}
    loadedSessions.value = {}
    loadingMessages.value = false
    loadingOlderMessages.value = false
    chatError.value = null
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
        // 保留当前正在流式接收的半成品消息，避免刷新或补拉历史时打断输出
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
        chatError.value = err instanceof Error ? err.message : '加载历史消息失败'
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
        chatError.value = err instanceof Error ? err.message : '加载更早消息失败'
      }
    } finally {
      loadingOlderMessages.value = false
    }
  }

  async function loadWorkspaces(): Promise<void> {
    loadingWorkspaces.value = true
    chatError.value = null
    try {
      const list = await workspacesApi.listWorkspaces()
      workspaces.value = list
      if (list.length === 0) {
        activeWorkspaceId.value = null
        activeSessionId.value = null
        return
      }

      const stillExists = list.some((w) => w.id === activeWorkspaceId.value)
      const targetId = stillExists ? activeWorkspaceId.value! : list[0]!.id
      await selectWorkspace(targetId)
    } catch (err) {
      chatError.value = err instanceof Error ? err.message : '加载工作区失败'
    } finally {
      loadingWorkspaces.value = false
    }
  }

  async function selectWorkspace(workspaceId: string): Promise<void> {
    activeWorkspaceId.value = workspaceId
    loadingSessions.value = true
    chatError.value = null
    try {
      const sessions = await sessionsApi.listSessions(workspaceId)
      sessionsByWorkspace.value[workspaceId] = sessions
      const stillInWs = sessions.some((s) => s.id === activeSessionId.value)
      if (!stillInWs) {
        activeSessionId.value = sessions[0]?.id ?? null
      }
      if (activeSessionId.value) {
        void loadSessionMessages(activeSessionId.value)
      }
    } catch (err) {
      chatError.value = err instanceof Error ? err.message : '加载会话列表失败'
    } finally {
      loadingSessions.value = false
    }
  }

  async function createWorkspace(input: CreateWorkspaceInput): Promise<WorkspaceView> {
    const ws = await workspacesApi.createWorkspace(input)
    workspaces.value = [ws, ...workspaces.value]
    await selectWorkspace(ws.id)
    return ws
  }

  function selectSession(sessionId: string): void {
    activeSessionId.value = sessionId
    chatError.value = null
    loadingMessages.value = !loadedSessions.value[sessionId]
    void loadSessionMessages(sessionId)
  }

  async function createSession(title?: string): Promise<SessionView | null> {
    if (!activeWorkspaceId.value) return null
    const wsId = activeWorkspaceId.value
    const session = await sessionsApi.createSession(wsId, title)
    const prev = sessionsByWorkspace.value[wsId] ?? []
    sessionsByWorkspace.value[wsId] = [session, ...prev]
    messagesBySession.value[session.id] = []
    hasMoreBySession.value[session.id] = false
    nextBeforeBySession.value[session.id] = null
    loadedSessions.value[session.id] = true
    activeSessionId.value = session.id
    loadingMessages.value = false
    chatError.value = null
    return session
  }

  async function sendMessage(
    text: string,
    behavior: MessageBehavior = 'new',
  ): Promise<void> {
    const session = activeSession.value
    const trimmed = text.trim()
    if (!session || !trimmed) return

    chatError.value = null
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
      chatError.value = msg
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
    chatError.value = null
    try {
      await sessionsApi.abortSession(session.id)
    } catch (err) {
      chatError.value = err instanceof Error ? err.message : '停止会话失败'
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
    workspaces,
    activeWorkspaceId,
    activeWorkspace,
    sessionsByWorkspace,
    activeSessions,
    activeSessionId,
    activeSession,
    activeMessages,
    activeQueue,
    activeHasMore,
    isActiveSessionLoaded,
    loadingWorkspaces,
    loadingSessions,
    loadingMessages,
    loadingOlderMessages,
    sendingMessage,
    chatError,
    setUserContext,
    resetAll,
    loadWorkspaces,
    selectWorkspace,
    createWorkspace,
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
}
