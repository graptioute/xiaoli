import { onUnmounted, ref, watch, type Ref } from 'vue'
import { refreshSession, triggerUnauthorized, wasRefreshUnauthorized } from '../api/http.ts'
import type { SseEventEnvelope, SseSnapshotData } from '../api/types.ts'

export type SseConnectionState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'error'

export type SessionEventHandlers = {
  onSnapshot?: (data: SseSnapshotData) => void
  onStatus?: (data: {
    sessionId: string
    seq?: number
    state: string
  }) => void
  onAssistantDelta?: (sessionId: string, seq: number, text: string) => void
  onThinkingDelta?: (sessionId: string, seq: number, text: string) => void
  onToolStart?: (
    sessionId: string,
    seq: number,
    payload: { call_id: string; name: string; args: unknown },
  ) => void
  onToolUpdate?: (
    sessionId: string,
    seq: number,
    payload: { call_id: string; name: string },
  ) => void
  onToolEnd?: (
    sessionId: string,
    seq: number,
    payload: {
      call_id: string
      name: string
      is_error: boolean
      duration_ms: number | null
      result: unknown
    },
  ) => void
  onQueue?: (
    sessionId: string,
    seq: number,
    payload: { steering: string[]; follow_up: string[] },
  ) => void
  onTitle?: (sessionId: string, seq: number, payload: { title?: string }) => void
  onUsage?: (sessionId: string, seq: number, payload: unknown) => void
  onError?: (
    sessionId: string,
    seq: number,
    payload: { message: string; retryable?: boolean },
  ) => void
  onDone?: (sessionId: string, seq: number, payload: { aborted?: boolean }) => void
}

const BACKOFF_DELAYS_MS = [1000, 2000, 5000, 5000, 5000]
const MAX_CONSECUTIVE_FAILURES = 5

function safeParseJson<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export function useSessionEvents(
  sessionId: Ref<string | null>,
  handlers: SessionEventHandlers,
) {
  const connectionState = ref<SseConnectionState>('idle')
  const lastHeartbeatAt = ref<string | null>(null)
  const retryCount = ref(0)

  let source: EventSource | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let currentTargetId: string | null = null
  let disposed = false

  function clearTimer(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  function closeSource(): void {
    clearTimer()
    if (source) {
      source.close()
      source = null
    }
  }

  function disconnect(): void {
    closeSource()
    currentTargetId = null
    retryCount.value = 0
    connectionState.value = 'idle'
  }

  function openStream(targetId: string): void {
    closeSource()
    if (disposed || !targetId) {
      return
    }

    currentTargetId = targetId
    connectionState.value = retryCount.value > 0 ? 'reconnecting' : 'connecting'

    const url = `/api/sessions/${encodeURIComponent(targetId)}/events`
    const es = new EventSource(url, { withCredentials: true })
    source = es

    es.onopen = () => {
      if (source !== es) return
      retryCount.value = 0
      connectionState.value = 'open'
    }

    es.addEventListener('heartbeat', (event) => {
      const data = safeParseJson<{ at?: string }>(event.data)
      lastHeartbeatAt.value = data?.at ?? new Date().toISOString()
    })

    es.addEventListener('snapshot', (event) => {
      const data = safeParseJson<SseSnapshotData>(event.data)
      if (data) {
        handlers.onSnapshot?.(data)
      }
    })

    // status 事件兼容两种格式：
    // 1) 普通 agent 事件：{ sessionId, seq, kind: 'status', payload: { state } }
    // 2) worker_exited 通过 publishRaw 发送：{ sessionId, state }
    es.addEventListener('status', (event) => {
      const data = safeParseJson<{
        sessionId?: string
        seq?: number
        payload?: { state?: string }
        state?: string
      }>(event.data)
      if (!data) return
      const state = data.payload?.state ?? data.state
      if (!state) return
      handlers.onStatus?.({
        sessionId: data.sessionId ?? targetId,
        seq: data.seq,
        state,
      })
    })

    es.addEventListener('assistant_delta', (event) => {
      const env = safeParseJson<SseEventEnvelope<{ text?: string }>>(event.data)
      if (env && typeof env.payload?.text === 'string') {
        handlers.onAssistantDelta?.(env.sessionId, env.seq, env.payload.text)
      }
    })

    es.addEventListener('thinking_delta', (event) => {
      const env = safeParseJson<SseEventEnvelope<{ text?: string }>>(event.data)
      if (env && typeof env.payload?.text === 'string') {
        handlers.onThinkingDelta?.(env.sessionId, env.seq, env.payload.text)
      }
    })

    es.addEventListener('tool_start', (event) => {
      const env =
        safeParseJson<SseEventEnvelope<{ call_id: string; name: string; args: unknown }>>(
          event.data,
        )
      if (env && env.payload) {
        handlers.onToolStart?.(env.sessionId, env.seq, env.payload)
      }
    })

    es.addEventListener('tool_update', (event) => {
      const env = safeParseJson<SseEventEnvelope<{ call_id: string; name: string }>>(event.data)
      if (env && env.payload) {
        handlers.onToolUpdate?.(env.sessionId, env.seq, env.payload)
      }
    })

    es.addEventListener('tool_end', (event) => {
      const env = safeParseJson<
        SseEventEnvelope<{
          call_id: string
          name: string
          is_error: boolean
          duration_ms: number | null
          result: unknown
        }>
      >(event.data)
      if (env && env.payload) {
        handlers.onToolEnd?.(env.sessionId, env.seq, env.payload)
      }
    })

    es.addEventListener('queue', (event) => {
      const env =
        safeParseJson<SseEventEnvelope<{ steering?: string[]; follow_up?: string[] }>>(event.data)
      if (env && env.payload) {
        handlers.onQueue?.(env.sessionId, env.seq, {
          steering: env.payload.steering ?? [],
          follow_up: env.payload.follow_up ?? [],
        })
      }
    })

    es.addEventListener('title', (event) => {
      const env = safeParseJson<SseEventEnvelope<{ title?: string }>>(event.data)
      if (env && env.payload) {
        handlers.onTitle?.(env.sessionId, env.seq, env.payload)
      }
    })

    es.addEventListener('usage', (event) => {
      const env = safeParseJson<SseEventEnvelope<unknown>>(event.data)
      if (env) {
        handlers.onUsage?.(env.sessionId, env.seq, env.payload)
      }
    })

    es.addEventListener('error', (event) => {
      if (!(event instanceof MessageEvent) || typeof event.data !== 'string') {
        return
      }
      const env =
        safeParseJson<SseEventEnvelope<{ message?: string; retryable?: boolean }>>(event.data)
      if (env && env.payload) {
        handlers.onError?.(env.sessionId, env.seq, {
          message: env.payload.message ?? '未知错误',
          retryable: env.payload.retryable,
        })
      }
    })

    es.addEventListener('done', (event) => {
      const env = safeParseJson<SseEventEnvelope<{ aborted?: boolean }>>(event.data)
      if (env) {
        handlers.onDone?.(env.sessionId, env.seq, env.payload ?? {})
      }
    })

    es.onerror = () => {
      if (source !== es) return
      es.close()
      source = null

      if (disposed || currentTargetId !== targetId) {
        return
      }

      void handleReconnect(targetId)
    }
  }

  async function handleReconnect(targetId: string): Promise<void> {
    connectionState.value = 'reconnecting'

    const refreshed = await refreshSession()
    if (disposed || currentTargetId !== targetId) {
      return
    }

    if (!refreshed && wasRefreshUnauthorized()) {
      connectionState.value = 'error'
      triggerUnauthorized()
      return
    }

    if (refreshed) {
      retryCount.value = 0
      openStream(targetId)
      return
    }

    retryCount.value += 1
    if (retryCount.value > MAX_CONSECUTIVE_FAILURES) {
      connectionState.value = 'error'
      return
    }

    const delay =
      BACKOFF_DELAYS_MS[Math.min(retryCount.value - 1, BACKOFF_DELAYS_MS.length - 1)] ?? 5000
    clearTimer()
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (!disposed && currentTargetId === targetId) {
        openStream(targetId)
      }
    }, delay)
  }

  function reconnect(): void {
    if (!sessionId.value) return
    retryCount.value = 0
    openStream(sessionId.value)
  }

  watch(
    sessionId,
    (nextId) => {
      if (!nextId) {
        disconnect()
      } else {
        retryCount.value = 0
        openStream(nextId)
      }
    },
    { immediate: true },
  )

  onUnmounted(() => {
    disposed = true
    disconnect()
  })

  return {
    connectionState,
    lastHeartbeatAt,
    reconnect,
    disconnect,
  }
}
