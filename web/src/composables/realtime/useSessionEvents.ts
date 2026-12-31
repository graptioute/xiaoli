/**
 * 会话级 SSE 多流连接池 composable。
 *
 * 维护 1 条当前活跃会话流，以及最多 `MAX_BACKGROUND_STREAMS` 条后台运行中会话的保活流：
 * - 切走运行中会话时保留连接，输出结束（或不再需要保活）后自动关闭释放
 * - 超出后台上限时按 LRU 淘汰最久未访问的流，降级到用户级 SSE + `after_seq`/`epoch` 断点续传
 * - 切回仍在池中的非错误流时直接复用，避免无意义重连
 */
import { onUnmounted, ref, type Ref, watch } from 'vue'
import { refreshSession, triggerUnauthorized, wasRefreshUnauthorized } from '@/api/http.ts'
import type {
	ApprovalOutcome,
	SandboxMode,
	SseEventEnvelope,
	SseModelChangedData,
	SsePermissionChangedData,
	SseSnapshotData
} from '@/api/types.ts'

/**
 * 单条 SSE 连接的状态：
 * - `idle`：未建立连接（无活跃会话、尚未连接或已主动断开）
 * - `connecting`：首次发起连接中（`retryCount === 0`）
 * - `open`：连接已建立，正常接收服务端事件
 * - `reconnecting`：连接异常断开，正在刷新凭证或按退避间隔重连中
 * - `error`：重连失败达到上限或鉴权失效（前台保留以供手动点击重连，后台流会直接释放）
 */
export type SseConnectionState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'error'

/**
 * 会话事件回调与连接池策略钩子。
 */
export type SessionEventHandlers = {
	/** 返回指定会话的断点续传游标；无可用游标时返回 null（建立全新连接） */
	getResumeCursor?: (sessionId: string) => { epoch: string; seq: number } | null
	/** 判断非活跃会话是否仍需在后台保持 SSE 连接（如正在输出或发送中） */
	shouldKeepAliveInBackground?: (sessionId: string) => boolean
	/** 收到服务端初始/补发后快照时触发 */
	onSnapshot?: (data: SseSnapshotData) => void
	/** 收到会话状态变化时触发（兼容普通事件与 worker_exited 原始事件） */
	onStatus?: (data: {
		sessionId: string
		epoch?: string
		seq?: number
		state: string
	}) => void
	/** 收到助手回复文本增量 */
	onAssistantDelta?: (sessionId: string, seq: number, text: string, epoch?: string) => void
	/** 收到思考过程文本增量 */
	onThinkingDelta?: (sessionId: string, seq: number, text: string, epoch?: string) => void
	/** 收到工具开始执行事件 */
	onToolStart?: (
		sessionId: string,
		seq: number,
		payload: { call_id: string; name: string; args: unknown },
		epoch?: string
	) => void
	/** 收到工具执行中间状态更新事件 */
	onToolUpdate?: (
		sessionId: string,
		seq: number,
		payload: { call_id: string; name: string },
		epoch?: string
	) => void
	/** 收到工具执行结束事件 */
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
	/** 收到服务端待处理 steering / follow_up 队列快照 */
	onQueue?: (
		sessionId: string,
		seq: number,
		payload: { steering: string[]; follow_up: string[] },
		epoch?: string
	) => void
	/** 收到会话标题更新事件 */
	onTitle?: (
		sessionId: string,
		seq: number,
		payload: { title?: string },
		epoch?: string
	) => void
	/** 收到会话模型切换事件（跨标签页同步） */
	onModelChanged?: (data: SseModelChangedData) => void
	/** 收到会话权限模式变更事件（跨标签页同步） */
	onPermissionChanged?: (data: SsePermissionChangedData) => void
	/** 收到人工审批挂起请求 */
	onApprovalRequested?: (
		sessionId: string,
		seq: number,
		payload: {
			approval_id: string
			call_id: string
			tool_name: string
			args_summary: unknown
			target_mode?: SandboxMode
			reason: string
			created_at: string
			expires_at: string
		},
		epoch?: string
	) => void
	/** 收到人工审批结算事件 */
	onApprovalResolved?: (
		sessionId: string,
		seq: number,
		payload: { approval_id: string; call_id: string; outcome: ApprovalOutcome },
		epoch?: string
	) => void
	/** 收到用量统计事件 */
	onUsage?: (sessionId: string, seq: number, payload: unknown, epoch?: string) => void
	/** 收到业务级错误事件（`event: error` 且为 MessageEvent） */
	onError?: (
		sessionId: string,
		seq: number,
		payload: { message: string; retryable?: boolean },
		epoch?: string
	) => void
	/** 收到本轮运行结束事件 */
	onDone?: (
		sessionId: string,
		seq: number,
		payload: { aborted?: boolean; provider?: string; model?: string },
		epoch?: string
	) => void
}

/** 连接池中单条会话流的运行时状态 */
type StreamEntry = {
	sessionId: string
	source: EventSource | null
	reconnectTimer: ReturnType<typeof setTimeout> | null
	retryCount: number
	state: SseConnectionState
	/** 最近一次打开/激活/切走的时间戳，用于后台超限时 LRU 淘汰 */
	lastTouchedAt: number
	/** 单调递增的连接代数，用于在原地复用 entry 时作废旧的异步重连任务 */
	generation: number
}

/** 断线重连退避间隔（毫秒） */
const BACKOFF_DELAYS_MS = [1000, 2000, 5000, 5000, 5000]
/** 连续重连失败上限；超出后前台标为 error，后台直接关闭释放 */
const MAX_CONSECUTIVE_FAILURES = 5
/** 允许同时保活的后台非活跃会话流上限（避免占满 HTTP/1.1 同源 6 连接池） */
const MAX_BACKGROUND_STREAMS = 2

/** 安全解析 JSON 载荷，失败时返回 null */
function safeParseJson<T>(raw: string): T | null {
	try {
		return JSON.parse(raw) as T
	} catch {
		return null
	}
}

/**
 * 订阅并管理会话级 SSE 事件流（支持多条后台 running 流保活与断点续传）。
 *
 * @param sessionId 当前活跃会话 ID（为 null 时仅维护已有后台保活流）
 * @param handlers 各类事件回调、断点游标与后台保活策略钩子
 * @returns 当前活跃连接状态、最近心跳时间、手动重连/全部断开及单会话连接检查方法
 */
export function useSessionEvents(
	sessionId: Ref<string | null>,
	handlers: SessionEventHandlers
) {
	/** 当前活跃会话的连接状态 */
	const connectionState = ref<SseConnectionState>('idle')
	/** 当前活跃会话最近一次收到 heartbeat 的时间戳 */
	const lastHeartbeatAt = ref<string | null>(null)
	/** 当前处于后台保活池中的非活跃会话 ID 列表（供响应式 watch 监听） */
	const backgroundIds = ref<string[]>([])

	/** 所有已打开/待重连会话流的索引表（sessionId -> StreamEntry） */
	const streams = new Map<string, StreamEntry>()
	/** 组件卸载标记，避免异步回调在卸载后继续创建连接 */
	let disposed = false

	/** 将 streams 中除当前活跃会话外的 ID 同步到 backgroundIds */
	function syncBackgroundIds(): void {
		const activeId = sessionId.value
		const next: string[] = []
		for (const id of streams.keys()) {
			if (id !== activeId) {
				next.push(id)
			}
		}
		const prev = backgroundIds.value
		if (prev.length === next.length && prev.every((id, index) => id === next[index])) {
			return
		}
		backgroundIds.value = next
	}

	/** 将当前活跃会话的连接状态同步到 connectionState */
	function syncActiveConnectionState(): void {
		const activeId = sessionId.value
		if (!activeId) {
			connectionState.value = 'idle'
			return
		}
		connectionState.value = streams.get(activeId)?.state ?? 'idle'
	}

	/** 清除单条流上的重连定时器 */
	function clearEntryTimer(entry: StreamEntry): void {
		if (entry.reconnectTimer !== null) {
			clearTimeout(entry.reconnectTimer)
			entry.reconnectTimer = null
		}
	}

	/** 关闭单条流的 EventSource 并清理其重连定时器（保留池中条目） */
	function closeEntrySource(entry: StreamEntry): void {
		entry.generation += 1
		clearEntryTimer(entry)
		if (entry.source) {
			entry.source.close()
			entry.source = null
		}
	}

	/** 完全关闭并从连接池中移除指定会话的流条目 */
	function closeEntry(targetId: string): void {
		const entry = streams.get(targetId)
		if (!entry) return
		closeEntrySource(entry)
		streams.delete(targetId)
		syncBackgroundIds()
		syncActiveConnectionState()
	}

	/** 若指定会话不是当前活跃会话且不再需要保活，则关闭并释放其后台流（已释放返回 true） */
	function maybeReleaseBackgroundStream(targetId: string): boolean {
		if (targetId === sessionId.value) return false
		if (!handlers.shouldKeepAliveInBackground?.(targetId)) {
			closeEntry(targetId)
			return true
		}
		return false
	}

	/**
	 * 清理多余的后台流：先关闭不再需要保活的非活跃流；
	 * 若仍超过 `MAX_BACKGROUND_STREAMS`，按 `lastTouchedAt` 淘汰最久未访问的流
	 * （被淘汰的会话由 `/api/events` 兜底，切回时走 `after_seq`/`epoch` 续传）。
	 */
	function evictExcessBackgroundStreams(): void {
		for (const entry of [...streams.values()]) {
			maybeReleaseBackgroundStream(entry.sessionId)
		}

		const activeId = sessionId.value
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

	/** 判断指定会话（无论前台或后台）当前是否持有已打开的 SSE 连接 */
	function isSessionStreamOpen(targetId: string): boolean {
		return streams.get(targetId)?.state === 'open'
	}

	/** 关闭连接池中的全部 SSE 连接并清空状态 */
	function disconnect(): void {
		for (const entry of streams.values()) {
			closeEntrySource(entry)
		}
		streams.clear()
		lastHeartbeatAt.value = null
		syncBackgroundIds()
		syncActiveConnectionState()
	}

	/**
	 * 为指定会话建立（或重建）SSE 连接：
	 * 1. 创建或复用 `streams` 中的条目，关闭旧连接，更新 `lastTouchedAt` 与状态（`connecting` / `reconnecting`）。
	 * 2. 若 `getResumeCursor` 返回有效游标，附加 `after_seq` / `epoch` 查询参数请求服务端断点补发。
	 * 3. 统一用 `addEventListener` 绑定事件，并通过 `entry.source !== es` 防止已关闭的旧连接误触发。
	 * 4. 在 `snapshot` / `status` / `done` 后按需释放后台流；连接级 `error` 交给 `handleReconnect` 处理。
	 */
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
				lastTouchedAt: Date.now(),
				generation: 0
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

		// 拼接断点续传查询参数（服务端仍会优先使用 Last-Event-ID 请求头）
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
		// 以下每个监听器首行均校验 `entry.source !== es`，防止已关闭的旧连接误触发回调
		es.addEventListener('open', () => {
			if (entry.source !== es) return
			entry.retryCount = 0
			entry.state = 'open'
			syncActiveConnectionState()
		})

		es.addEventListener('heartbeat', (event) => {
			if (entry.source !== es) return
			// 仅记录当前活跃会话的心跳时间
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
				// 先交由 store 同步状态，再决定后台流是否可立即释放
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
			// 非运行终态时立即尝试释放后台流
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

		es.addEventListener('model_changed', (event) => {
			if (entry.source !== es) return
			const data = safeParseJson<SseModelChangedData>(event.data)
			if (data && typeof data.sessionId === 'string') {
				handlers.onModelChanged?.(data)
			}
		})

		es.addEventListener('permission_changed', (event) => {
			if (entry.source !== es) return
			const data = safeParseJson<SsePermissionChangedData>(event.data)
			if (data && typeof data.sessionId === 'string') {
				handlers.onPermissionChanged?.(data)
			}
		})

		es.addEventListener('approval_requested', (event) => {
			if (entry.source !== es) return
			const env = safeParseJson<
				SseEventEnvelope<{
					approval_id: string
					call_id: string
					tool_name: string
					args_summary: unknown
					target_mode?: SandboxMode
					reason: string
					created_at: string
					expires_at: string
				}>
			>(event.data)
			if (env && env.payload && typeof env.payload.approval_id === 'string') {
				handlers.onApprovalRequested?.(env.sessionId, env.seq, env.payload, env.epoch)
			}
		})

		es.addEventListener('approval_resolved', (event) => {
			if (entry.source !== es) return
			const env = safeParseJson<
				SseEventEnvelope<{ approval_id: string; call_id: string; outcome: ApprovalOutcome }>
			>(event.data)
			if (env && env.payload && typeof env.payload.approval_id === 'string') {
				handlers.onApprovalResolved?.(env.sessionId, env.seq, env.payload, env.epoch)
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

			// 连接级错误：关闭当前实例，防止浏览器 EventSource 自带无限重试
			closeEntrySource(entry)

			if (disposed || streams.get(targetId) !== entry) {
				return
			}

			// 后台流已无需保活时直接释放，不再发起重连
			if (maybeReleaseBackgroundStream(targetId)) {
				return
			}

			void handleReconnect(targetId)
		})

		es.addEventListener('done', (event) => {
			if (entry.source !== es) return
			const env =
				safeParseJson<SseEventEnvelope<{ aborted?: boolean; provider?: string; model?: string }>>(
					event.data
				)
			if (env) {
				// onDone 会先同步处理待发队列；若下一轮被触发，下面的保活判断会继续保留连接
				handlers.onDone?.(env.sessionId, env.seq, env.payload ?? {}, env.epoch)
				maybeReleaseBackgroundStream(targetId)
			}
		})
	}

	/**
	 * 处理连接级断线重连：先尝试刷新登录态，再按退避间隔重建 SSE 连接。
	 *
	 * 若是后台流，遇到未授权、无需保活或超过最大重试次数时会直接关闭释放。
	 */
	async function handleReconnect(targetId: string): Promise<void> {
		const entry = streams.get(targetId)
		if (!entry || disposed) {
			return
		}

		if (maybeReleaseBackgroundStream(targetId)) {
			return
		}

		entry.state = 'reconnecting'
		syncActiveConnectionState()
		const generation = ++entry.generation

		// 先尝试刷新会话凭证（区分 token 过期与临时网络波动）
		const refreshed = await refreshSession()
		if (disposed || streams.get(targetId) !== entry || entry.generation !== generation) {
			return
		}

		if (maybeReleaseBackgroundStream(targetId)) {
			return
		}

		// 刷新明确返回未授权：通知全局登出并释放后台流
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
			openStream(targetId, { resetRetry: true })
			return
		}

		entry.retryCount += 1
		if (entry.retryCount > MAX_CONSECUTIVE_FAILURES) {
			// 后台流超过重试上限直接释放；前台流保留 error 状态供用户手动点击重连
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
			if (disposed || streams.get(targetId) !== entry || entry.generation !== generation) {
				return
			}
			if (maybeReleaseBackgroundStream(targetId)) {
				return
			}
			openStream(targetId)
		}, delay)
	}

	/** 手动重连当前活跃会话的 SSE 流（重置重试计数） */
	function reconnect(): void {
		if (!sessionId.value) return
		openStream(sessionId.value, { resetRetry: true })
	}

	/**
	 * 监听活跃会话切换（`sessionId` 变化，且通过 `immediate: true` 在首次挂载时立即执行）：
	 * 1. 处理切走的旧会话（`prevId`）：若仍在运行或发送中（`shouldKeepAliveInBackground` 为真），
	 *    保留其 SSE 连接转入后台保活池并刷新 `lastTouchedAt`；否则立即关闭释放。
	 * 2. 先整理后台保活池（清理无需保活的条目，超出 `MAX_BACKGROUND_STREAMS` 时按 LRU 淘汰最久未访问的流），
	 *    在新建连接前先腾出 HTTP/1.1 连接槽（此时 `sessionId.value` 已是 `nextId`，若其已在池中不会被淘汰）。
	 * 3. 若切入新会话（`nextId` 非空）：若已在连接池中且状态为 `open` / `connecting` / `reconnecting`，
	 *    直接复用并刷新 `lastTouchedAt`（避免断开重连闪烁）；否则新建或重建连接并重置重试计数。
	 * 4. 同步 `backgroundIds` 与当前活跃连接状态 `connectionState`。
	 */
	watch(
		sessionId,
		(nextId, prevId) => {
			if (prevId !== nextId) {
				lastHeartbeatAt.value = null
			}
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

			evictExcessBackgroundStreams()

			if (nextId) {
				const existing = streams.get(nextId)
				if (existing && existing.state !== 'error' && existing.state !== 'idle') {
					existing.lastTouchedAt = Date.now()
				} else {
					openStream(nextId, { resetRetry: true })
				}
			}

			syncBackgroundIds()
			syncActiveConnectionState()
		},
		{ immediate: true }
	)

	/**
	 * 监听后台保活流的响应式状态变化（兜底自动释放）：
	 * 1. `streams` 是普通 `Map` 不具备响应性，因此通过响应式 `backgroundIds` 作为桥梁，
	 *    在 getter 中为每个后台会话读取 `shouldKeepAliveInBackground(id)` 以收集依赖。
	 * 2. 除了 `snapshot` / `status` / `done` 回调里的主动释放外，当后台会话因 `error`、
	 *    HTTP `sendMessage` 失败、归档或 store `reset()` 等路径变为不再需要保活时，
	 *    该 `watch` 会在下一响应式 tick 自动捕获变化。
	 * 3. 回调内再次校验 `item.id !== sessionId.value` 作为保护，确保只关闭非活跃后台流，
	 *    不会误关刚刚切回前台的会话连接。
	 */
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

	// 组件卸载时标记已销毁并关闭所有连接与定时器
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
