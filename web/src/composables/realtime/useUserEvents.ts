import { onUnmounted, ref, type Ref, watch } from 'vue'
import { refreshSession, triggerUnauthorized, wasRefreshUnauthorized } from '@/api/http.ts'
import type {
	UserSessionApprovalEvent,
	UserSessionModelEvent,
	UserSessionPermissionEvent,
	UserSessionStatusEvent,
	UserSessionTitleEvent
} from '@/api/types.ts'
import type { SseConnectionState } from './useSessionEvents.ts'

export type UserEventHandlers = {
	onSessionStatus?: (data: UserSessionStatusEvent) => void
	onSessionTitle?: (data: UserSessionTitleEvent) => void
	onSessionModel?: (data: UserSessionModelEvent) => void
	onSessionPermission?: (data: UserSessionPermissionEvent) => void
	onSessionApproval?: (data: UserSessionApprovalEvent) => void
	onReconnected?: () => void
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

export function useUserEvents(enabled: Ref<boolean>, handlers: UserEventHandlers) {
	const connectionState = ref<SseConnectionState>('idle')
	const retryCount = ref(0)

	let source: EventSource | null = null
	let reconnectTimer: ReturnType<typeof setTimeout> | null = null
	let disposed = false
	let hadDisconnect = false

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
		hadDisconnect = false
		retryCount.value = 0
		connectionState.value = 'idle'
	}

	function openStream(): void {
		closeSource()
		if (disposed || !enabled.value) {
			return
		}

		connectionState.value = retryCount.value > 0 ? 'reconnecting' : 'connecting'
		const es = new EventSource('/api/events', { withCredentials: true })
		source = es

		// 使用 addEventListener 而非 es.onopen/onerror 属性赋值，
		// 避免浏览器扩展 Proxy 劫持 EventSource 时 Reflect.set 触发 Illegal invocation
		es.addEventListener('open', () => {
			if (source !== es) return
			retryCount.value = 0
			connectionState.value = 'open'
			if (hadDisconnect) {
				hadDisconnect = false
				handlers.onReconnected?.()
			}
		})

		es.addEventListener('connected', () => {
			if (source !== es) return
		})

		es.addEventListener('heartbeat', () => {
			if (source !== es) return
		})

		es.addEventListener('session_status', (event) => {
			if (source !== es) return
			const data = safeParseJson<UserSessionStatusEvent>(event.data)
			if (data && typeof data.sessionId === 'string' && typeof data.status === 'string') {
				handlers.onSessionStatus?.(data)
			}
		})

		es.addEventListener('session_title', (event) => {
			if (source !== es) return
			const data = safeParseJson<UserSessionTitleEvent>(event.data)
			if (data && typeof data.sessionId === 'string' && typeof data.title === 'string') {
				handlers.onSessionTitle?.(data)
			}
		})

		es.addEventListener('session_model', (event) => {
			if (source !== es) return
			const data = safeParseJson<UserSessionModelEvent>(event.data)
			if (data && typeof data.sessionId === 'string') {
				handlers.onSessionModel?.(data)
			}
		})

		es.addEventListener('session_permission', (event) => {
			if (source !== es) return
			const data = safeParseJson<UserSessionPermissionEvent>(event.data)
			if (data && typeof data.sessionId === 'string') {
				handlers.onSessionPermission?.(data)
			}
		})

		es.addEventListener('session_approval', (event) => {
			if (source !== es) return
			const data = safeParseJson<UserSessionApprovalEvent>(event.data)
			if (data && typeof data.sessionId === 'string' && typeof data.pendingCount === 'number') {
				handlers.onSessionApproval?.(data)
			}
		})

		es.addEventListener('error', (event) => {
			if (source !== es) return
			if (event instanceof MessageEvent) {
				return
			}

			es.close()
			source = null
			hadDisconnect = true

			if (disposed || !enabled.value) {
				return
			}

			void handleReconnect()
		})
	}

	async function handleReconnect(): Promise<void> {
		connectionState.value = 'reconnecting'

		const refreshed = await refreshSession()
		if (disposed || !enabled.value) {
			return
		}

		if (!refreshed && wasRefreshUnauthorized()) {
			connectionState.value = 'error'
			triggerUnauthorized()
			return
		}

		if (refreshed) {
			retryCount.value = 0
			openStream()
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
			if (!disposed && enabled.value) {
				openStream()
			}
		}, delay)
	}

	function reconnect(): void {
		if (!enabled.value) return
		retryCount.value = 0
		openStream()
	}

	watch(
		enabled,
		(nextEnabled) => {
			if (!nextEnabled) {
				disconnect()
			} else {
				retryCount.value = 0
				openStream()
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
		reconnect,
		disconnect
	}
}
