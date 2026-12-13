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

const MAX_STORED_MESSAGES_PER_SESSION = 50
const STORAGE_KEY_PREFIX = 'xiaoli_chat_messages_v1:'

const workspaces = ref<WorkspaceView[]>([])
const activeWorkspaceId = ref<string | null>(null)
const sessionsByWorkspace = ref<Record<string, SessionView[]>>({})
const activeSessionId = ref<string | null>(null)
const messagesBySession = ref<Record<string, ChatMessage[]>>({})
const lastSeqBySession = ref<Record<string, number>>({})
const queueStateBySession = ref<Record<string, QueueState>>({})

const loadingWorkspaces = ref(false)
const loadingSessions = ref(false)
const sendingMessage = ref(false)
const chatError = ref<string | null>(null)

let currentUserId: string | null = null

function storageKey(userId: string): string {
  return `${STORAGE_KEY_PREFIX}${userId}`
}

function loadPersistedMessages(userId: string): void {
  try {
    const raw = sessionStorage.getItem(storageKey(userId))
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, ChatMessage[]>
    if (parsed && typeof parsed === 'object') {
      // 重载后不再保留未完成的流式状态，避免卡在“输出中”光标
      const sanitized: Record<string, ChatMessage[]> = {}
      for (const [sid, list] of Object.entries(parsed)) {
        if (!Array.isArray(list)) continue
        sanitized[sid] = list.map((m) => (m.streaming ? { ...m, streaming: false } : m))
      }
      messagesBySession.value = sanitized
    }
  } catch {
    // ignore storage errors
  }
}

function persistMessages(): void {
  if (!currentUserId) return
  try {
    const trimmed: Record<string, ChatMessage[]> = {}
    for (const [sid, list] of Object.entries(messagesBySession.value)) {
      if (list.length > 0) {
        trimmed[sid] = list.slice(-MAX_STORED_MESSAGES_PER_SESSION)
      }
    }
    sessionStorage.setItem(storageKey(currentUserId), JSON.stringify(trimmed))
  } catch {
    // ignore quota errors
  }
}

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

  function setUserContext(userId: string): void {
    if (currentUserId === userId) return
    currentUserId = userId
    loadPersistedMessages(userId)
  }

  function resetAll(): void {
    if (currentUserId) {
      try {
        sessionStorage.removeItem(storageKey(currentUserId))
      } catch {
        // ignore
      }
    }
    currentUserId = null
    workspaces.value = []
    activeWorkspaceId.value = null
    sessionsByWorkspace.value = {}
    activeSessionId.value = null
    messagesBySession.value = {}
    lastSeqBySession.value = {}
    queueStateBySession.value = {}
    chatError.value = null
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
  }

  async function createSession(title?: string): Promise<SessionView | null> {
    if (!activeWorkspaceId.value) return null
    const wsId = activeWorkspaceId.value
    const session = await sessionsApi.createSession(wsId, title)
    const prev = sessionsByWorkspace.value[wsId] ?? []
    sessionsByWorkspace.value[wsId] = [session, ...prev]
    activeSessionId.value = session.id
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
    persistMessages()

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
      persistMessages()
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
        persistMessages()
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
    persistMessages()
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
    persistMessages()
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
    persistMessages()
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
    persistMessages()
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
    persistMessages()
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
    persistMessages()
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
    loadingWorkspaces,
    loadingSessions,
    sendingMessage,
    chatError,
    setUserContext,
    resetAll,
    loadWorkspaces,
    selectWorkspace,
    createWorkspace,
    selectSession,
    createSession,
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
