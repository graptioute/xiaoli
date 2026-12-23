import { onUnmounted, ref, type Ref, watch } from 'vue'
import { refreshSession, triggerUnauthorized, wasRefreshUnauthorized } from '../api/http.ts'
import type { SseEventEnvelope, SseSnapshotData } from '../api/types.ts'

export type SseConnectionState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'error'

export type SessionEventHandlers = {
	getResumeCursor?: (sessionId: string) => { epoch: string; seq: number } | null
	onSnapshot?: (data: SseSnapshotData) => void
	onStatus?: (data: {
		sessionId: string
		epoch?: string
		seq?: number
		state: string
	}) => void
	onAssistantDelta?: (sessionId: string, seq: number, text: string, epoch?: string) => void
	onThinkingDelta?: (sessionId: string, seq: number, text: string, epoch?: string) => void
	onToolStart?: (
		sessionId: string,
		seq: number,
		payload: { call_id: string; name: string; args: unknown },
		epoch?: string
	) => void
	onToolUpdate?: (
		sessionId: string,
		seq: number,
		payload: { call_id: string; name: string },
		epoch?: string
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
		epoch?: string
	) => void
	onQueue?: (
		sessionId: string,
		seq: number,
		payload: { steering: string[]; follow_up: string[] },
		epoch?: string
	) => void
	onTitle?: (
		sessionId: string,
		seq: number,
		payload: { title?: string },
		epoch?: string
	) => void
	onUsage?: (sessionId: string, seq: number, payload: unknown, epoch?: string) => void
	onError?: (
		sessionId: string,
		seq: number,
		payload: { message: string; retryable?: boolean },
		epoch?: string
	) => void
	onDone?: (
		sessionId: string,
		seq: number,
		payload: { aborted?: boolean },
		epoch?: string
	) => void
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
	handlers: SessionEventHandlers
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

		const qs = new URLSearchParams()
		const cursor = handlers.getResumeCursor?.(targetId)
		if (cursor && cursor.epoch && cursor.seq >= 0) {
			qs.set('after_seq', String(cursor.seq))
			qs.set('epoch', cursor.epoch)
		}
		const query = qs.toString()
		const url = `/api/sessions/${encodeURIComponent(targetId)}/events${query ? `?${query}` : ''}`
		const es = new EventSource(url, { withCredentials: true })
		source = es

		// 使用 addEventListener 而非 es.onopen/onerror 属性赋值，
		// 避免浏览器扩展 Proxy 劫持 EventSource 时 Reflect.set 触发 Illegal invocation
		es.addEventListener('open', () => {
			if (source !== es) return
			retryCount.value = 0
			connectionState.value = 'open'
		})

		es.addEventListener('heartbeat', (event) => {
			if (source !== es) return
			const data = safeParseJson<{ at?: string }>(event.data)
			lastHeartbeatAt.value = data?.at ?? new Date().toISOString()
		})

		es.addEventListener('snapshot', (event) => {
			if (source !== es) return
			const data = safeParseJson<SseSnapshotData>(event.data)
			if (data) {
				handlers.onSnapshot?.(data)
			}
		})

		// status 事件兼容两种格式：
		// 1) 普通 agent 事件：{ sessionId, epoch, seq, kind: 'status', payload: { state } }
		// 2) worker_exited 通过 publishRaw 发送：{ sessionId, state }
		es.addEventListener('status', (event) => {
			if (source !== es) return
			const data = safeParseJson<{
				sessionId?: string
				epoch?: string
				seq?: number
				payload?: { state?: string }
				state?: string
			}>(event.data)
			if (!data) return
			const state = data.payload?.state ?? data.state
			if (!state) return
			handlers.onStatus?.({
				sessionId: data.sessionId ?? targetId,
				epoch: data.epoch,
				seq: data.seq,
				state
			})
		})

		es.addEventListener('assistant_delta', (event) => {
			if (source !== es) return
			const env = safeParseJson<SseEventEnvelope<{ text?: string }>>(event.data)
			if (env && typeof env.payload?.text === 'string') {
				handlers.onAssistantDelta?.(env.sessionId, env.seq, env.payload.text, env.epoch)
			}
		})

		es.addEventListener('thinking_delta', (event) => {
			if (source !== es) return
			const env = safeParseJson<SseEventEnvelope<{ text?: string }>>(event.data)
			if (env && typeof env.payload?.text === 'string') {
				handlers.onThinkingDelta?.(env.sessionId, env.seq, env.payload.text, env.epoch)
			}
		})

		es.addEventListener('tool_start', (event) => {
			if (source !== es) return
			const env =
				safeParseJson<SseEventEnvelope<{ call_id: string; name: string; args: unknown }>>(
					event.data
				)
			if (env && env.payload) {
				handlers.onToolStart?.(env.sessionId, env.seq, env.payload, env.epoch)
			}
		})

		es.addEventListener('tool_update', (event) => {
			if (source !== es) return
			const env = safeParseJson<SseEventEnvelope<{ call_id: string; name: string }>>(event.data)
			if (env && env.payload) {
				handlers.onToolUpdate?.(env.sessionId, env.seq, env.payload, env.epoch)
			}
		})

		es.addEventListener('tool_end', (event) => {
			if (source !== es) return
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
				handlers.onToolEnd?.(env.sessionId, env.seq, env.payload, env.epoch)
			}
		})

		es.addEventListener('queue', (event) => {
			if (source !== es) return
			const env =
				safeParseJson<SseEventEnvelope<{ steering?: string[]; follow_up?: string[] }>>(event.data)
			if (env && env.payload) {
				handlers.onQueue?.(
					env.sessionId,
					env.seq,
					{
						steering: env.payload.steering ?? [],
						follow_up: env.payload.follow_up ?? []
					},
					env.epoch
				)
			}
		})

		es.addEventListener('title', (event) => {
			if (source !== es) return
			const env = safeParseJson<SseEventEnvelope<{ title?: string }>>(event.data)
			if (env && env.payload) {
				handlers.onTitle?.(env.sessionId, env.seq, env.payload, env.epoch)
			}
		})

		es.addEventListener('usage', (event) => {
			if (source !== es) return
			const env = safeParseJson<SseEventEnvelope<unknown>>(event.data)
			if (env) {
				handlers.onUsage?.(env.sessionId, env.seq, env.payload, env.epoch)
			}
		})

		// error 事件有两种来源：
		// 1) 服务端推送的命名事件 `event: error`（MessageEvent，带 JSON data）
		// 2) 连接级错误（普通 Event，例如 401 / 断网），触发自动刷新与重连
		es.addEventListener('error', (event) => {
			if (source !== es) return
			if (event instanceof MessageEvent) {
				if (typeof event.data !== 'string') {
					return
				}
				const env =
					safeParseJson<SseEventEnvelope<{ message?: string; retryable?: boolean }>>(event.data)
				if (env && env.payload) {
					handlers.onError?.(
						env.sessionId,
						env.seq,
						{
							message: env.payload.message ?? '未知错误',
							retryable: env.payload.retryable
						},
						env.epoch
					)
				}
				return
			}

			es.close()
			source = null

			if (disposed || currentTargetId !== targetId) {
				return
			}

			void handleReconnect(targetId)
		})

		es.addEventListener('done', (event) => {
			if (source !== es) return
			const env = safeParseJson<SseEventEnvelope<{ aborted?: boolean }>>(event.data)
			if (env) {
				handlers.onDone?.(env.sessionId, env.seq, env.payload ?? {}, env.epoch)
			}
		})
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
		{ immediate: true }
	)

	onUnmounted(() => {
		disposed = true
		disconnect()
	})

	return {
		connectionState,
		lastHeartbeatAt,
		reconnect,
		disconnect
	}
}
