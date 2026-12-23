import { onUnmounted, ref, type Ref, watch } from 'vue'
import { refreshSession, triggerUnauthorized, wasRefreshUnauthorized } from '../api/http.ts'
import type { SseEventEnvelope, SseSnapshotData } from '../api/types.ts'

export type SseConnectionState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'error'

export type SessionEventHandlers = {
	getResumeCursor?: (sessionId: string) => { epoch: string; seq: number } | null
	shouldKeepAliveInBackground?: (sessionId: string) => boolean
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

type StreamEntry = {
	sessionId: string
	source: EventSource | null
	reconnectTimer: ReturnType<typeof setTimeout> | null
	retryCount: number
	state: SseConnectionState
	lastTouchedAt: number
}

const BACKOFF_DELAYS_MS = [1000, 2000, 5000, 5000, 5000]
const MAX_CONSECUTIVE_FAILURES = 5
const MAX_BACKGROUND_STREAMS = 2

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
	const backgroundIds = ref<string[]>([])

	const streams = new Map<string, StreamEntry>()
	let disposed = false

	function syncBackgroundIds(): void {
		const activeId = sessionId.value
		const next: string[] = []
		for (const id of streams.keys()) {
			if (id !== activeId) {
				next.push(id)
			}
		}
		backgroundIds.value = next
	}

	function syncActiveConnectionState(): void {
		const activeId = sessionId.value
		if (!activeId) {
			connectionState.value = 'idle'
			return
		}
		connectionState.value = streams.get(activeId)?.state ?? 'idle'
	}

	function clearEntryTimer(entry: StreamEntry): void {
		if (entry.reconnectTimer !== null) {
			clearTimeout(entry.reconnectTimer)
			entry.reconnectTimer = null
		}
	}

	function closeEntrySource(entry: StreamEntry): void {
		clearEntryTimer(entry)
		if (entry.source) {
			entry.source.close()
			entry.source = null
		}
	}

	function closeEntry(targetId: string): void {
		const entry = streams.get(targetId)
		if (!entry) return
		closeEntrySource(entry)
		streams.delete(targetId)
		syncBackgroundIds()
		syncActiveConnectionState()
	}

	function maybeReleaseBackgroundStream(targetId: string): void {
		if (targetId === sessionId.value) return
		if (!handlers.shouldKeepAliveInBackground?.(targetId)) {
			closeEntry(targetId)
		}
	}

	function evictExcessBackgroundStreams(activeId: string | null): void {
		for (const entry of [...streams.values()]) {
			if (entry.sessionId !== activeId && !handlers.shouldKeepAliveInBackground?.(entry.sessionId)) {
				closeEntry(entry.sessionId)
			}
		}

		const backgroundEntries = [...streams.values()]
			.filter((entry) => entry.sessionId !== activeId)
			.sort((a, b) => a.lastTouchedAt - b.lastTouchedAt)

		while (backgroundEntries.length > MAX_BACKGROUND_STREAMS) {
			const oldest = backgroundEntries.shift()
			if (oldest) {
				closeEntry(oldest.sessionId)
			}
		}
	}

	function isSessionStreamOpen(targetId: string): boolean {
		return streams.get(targetId)?.state === 'open'
	}

	function disconnect(): void {
		for (const entry of streams.values()) {
			closeEntrySource(entry)
		}
		streams.clear()
		syncBackgroundIds()
		syncActiveConnectionState()
	}

	function openStream(targetId: string, options?: { resetRetry?: boolean }): void {
		if (disposed || !targetId) {
			return
		}

		let entry = streams.get(targetId)
		if (!entry) {
			entry = {
				sessionId: targetId,
				source: null,
				reconnectTimer: null,
				retryCount: 0,
				state: 'idle',
				lastTouchedAt: Date.now()
			}
			streams.set(targetId, entry)
		} else {
			closeEntrySource(entry)
		}

		if (options?.resetRetry) {
			entry.retryCount = 0
		}

		entry.lastTouchedAt = Date.now()
		entry.state = entry.retryCount > 0 ? 'reconnecting' : 'connecting'
		syncBackgroundIds()
		syncActiveConnectionState()

		const qs = new URLSearchParams()
		const cursor = handlers.getResumeCursor?.(targetId)
		if (cursor && cursor.epoch && cursor.seq >= 0) {
			qs.set('after_seq', String(cursor.seq))
			qs.set('epoch', cursor.epoch)
		}
		const query = qs.toString()
		const url = `/api/sessions/${encodeURIComponent(targetId)}/events${query ? `?${query}` : ''}`
		const es = new EventSource(url, { withCredentials: true })
		entry.source = es

		// 使用 addEventListener 而非 es.onopen/onerror 属性赋值，
		// 避免浏览器扩展 Proxy 劫持 EventSource 时 Reflect.set 触发 Illegal invocation
		es.addEventListener('open', () => {
			if (entry.source !== es) return
			entry.retryCount = 0
			entry.state = 'open'
			syncActiveConnectionState()
		})

		es.addEventListener('heartbeat', (event) => {
			if (entry.source !== es) return
			if (targetId === sessionId.value) {
				const data = safeParseJson<{ at?: string }>(event.data)
				lastHeartbeatAt.value = data?.at ?? new Date().toISOString()
			}
		})

		es.addEventListener('snapshot', (event) => {
			if (entry.source !== es) return
			const data = safeParseJson<SseSnapshotData>(event.data)
			if (data) {
				handlers.onSnapshot?.(data)
				maybeReleaseBackgroundStream(targetId)
			}
		})

		// status 事件兼容两种格式：
		// 1) 普通 agent 事件：{ sessionId, epoch, seq, kind: 'status', payload: { state } }
		// 2) worker_exited 通过 publishRaw 发送：{ sessionId, state }
		es.addEventListener('status', (event) => {
			if (entry.source !== es) return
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
			maybeReleaseBackgroundStream(targetId)
		})

		es.addEventListener('assistant_delta', (event) => {
			if (entry.source !== es) return
			const env = safeParseJson<SseEventEnvelope<{ text?: string }>>(event.data)
			if (env && typeof env.payload?.text === 'string') {
				handlers.onAssistantDelta?.(env.sessionId, env.seq, env.payload.text, env.epoch)
			}
		})

		es.addEventListener('thinking_delta', (event) => {
			if (entry.source !== es) return
			const env = safeParseJson<SseEventEnvelope<{ text?: string }>>(event.data)
			if (env && typeof env.payload?.text === 'string') {
				handlers.onThinkingDelta?.(env.sessionId, env.seq, env.payload.text, env.epoch)
			}
		})

		es.addEventListener('tool_start', (event) => {
			if (entry.source !== es) return
			const env =
				safeParseJson<SseEventEnvelope<{ call_id: string; name: string; args: unknown }>>(
					event.data
				)
			if (env && env.payload) {
				handlers.onToolStart?.(env.sessionId, env.seq, env.payload, env.epoch)
			}
		})

		es.addEventListener('tool_update', (event) => {
			if (entry.source !== es) return
			const env = safeParseJson<SseEventEnvelope<{ call_id: string; name: string }>>(event.data)
			if (env && env.payload) {
				handlers.onToolUpdate?.(env.sessionId, env.seq, env.payload, env.epoch)
			}
		})

		es.addEventListener('tool_end', (event) => {
			if (entry.source !== es) return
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
			if (entry.source !== es) return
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
			if (entry.source !== es) return
			const env = safeParseJson<SseEventEnvelope<{ title?: string }>>(event.data)
			if (env && env.payload) {
				handlers.onTitle?.(env.sessionId, env.seq, env.payload, env.epoch)
			}
		})

		es.addEventListener('usage', (event) => {
			if (entry.source !== es) return
			const env = safeParseJson<SseEventEnvelope<unknown>>(event.data)
			if (env) {
				handlers.onUsage?.(env.sessionId, env.seq, env.payload, env.epoch)
			}
		})

		// error 事件有两种来源：
		// 1) 服务端推送的命名事件 `event: error`（MessageEvent，带 JSON data）
		// 2) 连接级错误（普通 Event，例如 401 / 断网），触发自动刷新与重连
		es.addEventListener('error', (event) => {
			if (entry.source !== es) return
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
			entry.source = null

			if (disposed || streams.get(targetId) !== entry) {
				return
			}

			if (targetId !== sessionId.value && !handlers.shouldKeepAliveInBackground?.(targetId)) {
				closeEntry(targetId)
				return
			}

			void handleReconnect(targetId)
		})

		es.addEventListener('done', (event) => {
			if (entry.source !== es) return
			const env = safeParseJson<SseEventEnvelope<{ aborted?: boolean }>>(event.data)
			if (env) {
				handlers.onDone?.(env.sessionId, env.seq, env.payload ?? {}, env.epoch)
				maybeReleaseBackgroundStream(targetId)
			}
		})
	}

	async function handleReconnect(targetId: string): Promise<void> {
		const entry = streams.get(targetId)
		if (!entry || disposed) {
			return
		}

		if (targetId !== sessionId.value && !handlers.shouldKeepAliveInBackground?.(targetId)) {
			closeEntry(targetId)
			return
		}

		entry.state = 'reconnecting'
		syncActiveConnectionState()

		const refreshed = await refreshSession()
		if (disposed || streams.get(targetId) !== entry) {
			return
		}

		if (targetId !== sessionId.value && !handlers.shouldKeepAliveInBackground?.(targetId)) {
			closeEntry(targetId)
			return
		}

		if (!refreshed && wasRefreshUnauthorized()) {
			entry.state = 'error'
			syncActiveConnectionState()
			triggerUnauthorized()
			if (targetId !== sessionId.value) {
				closeEntry(targetId)
			}
			return
		}

		if (refreshed) {
			entry.retryCount = 0
			openStream(targetId, { resetRetry: true })
			return
		}

		entry.retryCount += 1
		if (entry.retryCount > MAX_CONSECUTIVE_FAILURES) {
			if (targetId !== sessionId.value) {
				closeEntry(targetId)
			} else {
				entry.state = 'error'
				syncActiveConnectionState()
			}
			return
		}

		const delay =
			BACKOFF_DELAYS_MS[Math.min(entry.retryCount - 1, BACKOFF_DELAYS_MS.length - 1)] ?? 5000
		clearEntryTimer(entry)
		entry.reconnectTimer = setTimeout(() => {
			entry.reconnectTimer = null
			if (disposed || streams.get(targetId) !== entry) {
				return
			}
			if (targetId !== sessionId.value && !handlers.shouldKeepAliveInBackground?.(targetId)) {
				closeEntry(targetId)
				return
			}
			openStream(targetId)
		}, delay)
	}

	function reconnect(): void {
		if (!sessionId.value) return
		openStream(sessionId.value, { resetRetry: true })
	}

	watch(
		sessionId,
		(nextId, prevId) => {
			if (prevId && prevId !== nextId) {
				const prevEntry = streams.get(prevId)
				if (prevEntry) {
					if (handlers.shouldKeepAliveInBackground?.(prevId)) {
						prevEntry.lastTouchedAt = Date.now()
					} else {
						closeEntry(prevId)
					}
				}
			}

			if (!nextId) {
				evictExcessBackgroundStreams(null)
				syncBackgroundIds()
				syncActiveConnectionState()
				return
			}

			const existing = streams.get(nextId)
			if (existing && existing.state !== 'error' && existing.state !== 'idle') {
				existing.lastTouchedAt = Date.now()
			} else {
				openStream(nextId, { resetRetry: true })
			}

			evictExcessBackgroundStreams(nextId)
			syncBackgroundIds()
			syncActiveConnectionState()
		},
		{ immediate: true }
	)

	watch(
		() =>
			backgroundIds.value.map((id) => ({
				id,
				keep: Boolean(handlers.shouldKeepAliveInBackground?.(id))
			})),
		(items) => {
			for (const item of items) {
				if (!item.keep && item.id !== sessionId.value) {
					closeEntry(item.id)
				}
			}
		}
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
		isSessionStreamOpen
	}
}
