/**
 * 将双通道 SSE 事件绑定到 `useSessionCatalogStore` 与 `useSessionChatStore`。
 *
 * 严格保持以下不变量：
 * - 明细流游标仅由明细流处理器推进，用户级流绝不推进游标（仅在无独立流续发时锚定 `done` 边界）；
 * - `onDone` 必须在返回给 `useSessionEvents` 判断后台释放前同步触发下一条本地队列发送。
 */
import type {
	ApprovalOutcome,
	SandboxMode,
	SseModelChangedData,
	SsePermissionChangedData,
	SseSnapshotData,
	UserSessionApprovalEvent,
	UserSessionModelEvent,
	UserSessionPermissionEvent,
	UserSessionStatusEvent,
	UserSessionTitleEvent
} from '@/api/types.ts'
import type { useSessionCatalogStore } from '../../stores/session/catalog/catalogStore.ts'
import type { useSessionChatStore } from '../../stores/session/chat/chatStore.ts'
import type { StreamCursor } from '../../stores/session/types.ts'
import { isRunningStatus } from '../../stores/session/utils.ts'
import {
	acceptDetailSeq,
	claimDoneKey,
	consumeReloadOnDone,
	decideSnapshotHistorySync,
	getResumeCursorFromSync,
	markReloadOnDone,
	markStaleAtBoundary,
	resolveSnapshotStatus,
	syncSnapshotCursor
} from './streamSync.ts'
import type { SessionEventHandlers } from './useSessionEvents.ts'

export type SessionRealtimeDeps = {
	catalogStore: ReturnType<typeof useSessionCatalogStore>
	chatStore: ReturnType<typeof useSessionChatStore>
}

export function bindRealtimeHandlers(deps: SessionRealtimeDeps) {
	const { catalogStore, chatStore } = deps

	// ---- 会话明细流（/api/sessions/:id/events） ----

	function shouldKeepStreamAlive(sessionId: string): boolean {
		return chatStore.isSending(sessionId) || catalogStore.isRunning(sessionId)
	}

	function getResumeCursor(sessionId: string): StreamCursor | null {
		return getResumeCursorFromSync(
			chatStore.getRuntime(sessionId),
			catalogStore.isRunning(sessionId)
		)
	}

	function acceptSeqOnly(
		sessionId: string,
		seq: number,
		_payload: unknown,
		epoch?: string
	): void {
		acceptDetailSeq(chatStore.ensureRuntime(sessionId), seq, epoch)
	}

	function handleSnapshot(data: SseSnapshotData): void {
		const prevSession = catalogStore.findById(data.sessionId)
		const runtime = chatStore.ensureRuntime(data.sessionId)

		// 1. 保护刚发消息时的乐观 starting 状态不被旧 idle 快照冲掉
		const effectiveStatus = resolveSnapshotStatus(data, runtime.sending)
		const pendingApprovals = data.pendingApprovals ?? []
		chatStore.syncPendingApprovals(data.sessionId, pendingApprovals)
		catalogStore.patchSession(data.sessionId, {
			status: effectiveStatus,
			modelId: data.modelId,
			model: data.model,
			thinking: data.thinking,
			pendingApprovalCount: pendingApprovals.length,
			...(data.permission
				? {
						permissionPreset: data.permission.preset,
						sandboxMode: data.permission.sandboxMode,
						approvalPolicy: data.permission.approvalPolicy,
						effectivePermissionPreset: data.permission.effectivePreset
					}
				: {})
		})

		// 2. 服务端已停止运行时，闭合本地残留的流式气泡
		const hadActiveStreaming = chatStore.hasStreamingTail(data.sessionId)
		if (!isRunningStatus(effectiveStatus)) {
			chatStore.endStreaming(data.sessionId)
		}

		// 3. 对齐游标，并决定是否需要补拉 JSONL 历史兜底
		const { prevCursor, epochChanged } = syncSnapshotCursor(runtime, data)
		const syncDecision = decideSnapshotHistorySync({
			resumed: Boolean(data.resumed),
			historyLoaded: runtime.loaded,
			isRunning: isRunningStatus(effectiveStatus),
			epochChanged,
			prevSeq: prevCursor?.seq ?? null,
			latestSeq: data.latestSeq,
			hadActiveStreaming,
			wasBusyLocally: isRunningStatus(prevSession?.status)
		})

		if (syncDecision === 'reload_now') {
			consumeReloadOnDone(runtime)
			void chatStore.loadSessionMessages(data.sessionId, {
				force: true,
				preserveStreaming: false
			})
		} else if (syncDecision === 'reload_on_done') {
			markReloadOnDone(runtime)
		}
	}

	function handleStatus(data: {
		sessionId: string
		epoch?: string
		seq?: number
		state: string
	}): void {
		const runtime = chatStore.ensureRuntime(data.sessionId)
		if (typeof data.seq === 'number' && !acceptDetailSeq(runtime, data.seq, data.epoch)) {
			return
		}
		catalogStore.patchSession(data.sessionId, { status: data.state })
		if (!isRunningStatus(data.state)) {
			chatStore.endStreaming(data.sessionId)
			chatStore.clearPendingApprovals(data.sessionId)
			catalogStore.patchSession(data.sessionId, { pendingApprovalCount: 0 })
			if (consumeReloadOnDone(runtime)) {
				void chatStore.loadSessionMessages(data.sessionId, {
					force: true,
					preserveStreaming: false
				})
			}
		}
	}

	function handleAssistantDelta(
		sessionId: string,
		seq: number,
		text: string,
		epoch?: string
	): void {
		if (!acceptDetailSeq(chatStore.ensureRuntime(sessionId), seq, epoch)) return
		chatStore.queueDelta(sessionId, 'text', text)
	}

	function handleThinkingDelta(
		sessionId: string,
		seq: number,
		text: string,
		epoch?: string
	): void {
		if (!acceptDetailSeq(chatStore.ensureRuntime(sessionId), seq, epoch)) return
		chatStore.queueDelta(sessionId, 'thinking', text)
	}

	function handleToolStart(
		sessionId: string,
		seq: number,
		payload: { call_id: string; name: string; args: unknown },
		epoch?: string
	): void {
		if (!acceptDetailSeq(chatStore.ensureRuntime(sessionId), seq, epoch)) return
		chatStore.appendToolStart(sessionId, payload)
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
		if (!acceptDetailSeq(chatStore.ensureRuntime(sessionId), seq, epoch)) return
		chatStore.completeToolCall(sessionId, payload)
	}

	function handleTitle(
		sessionId: string,
		seq: number,
		payload: { title?: string },
		epoch?: string
	): void {
		if (!acceptDetailSeq(chatStore.ensureRuntime(sessionId), seq, epoch)) return
		if (payload.title) {
			catalogStore.patchSession(sessionId, { title: payload.title })
		}
	}

	function handleError(
		sessionId: string,
		seq: number,
		payload: { message: string; retryable?: boolean },
		epoch?: string
	): void {
		if (!acceptDetailSeq(chatStore.ensureRuntime(sessionId), seq, epoch)) return
		chatStore.appendErrorPart(sessionId, payload.message)
		catalogStore.patchSession(sessionId, {
			status: 'failed',
			lastError: payload.message
		})
	}

	function handleDone(
		sessionId: string,
		seq: number,
		payload: { aborted?: boolean; provider?: string; model?: string },
		epoch?: string
	): void {
		const runtime = chatStore.ensureRuntime(sessionId)
		if (!acceptDetailSeq(runtime, seq, epoch)) return
		const { alreadyClaimed } = claimDoneKey(runtime, seq, epoch)

		chatStore.endStreaming(sessionId, {
			aborted: payload.aborted,
			provider: payload.provider,
			model: payload.model
		})
		chatStore.clearPendingApprovals(sessionId)
		catalogStore.patchSession(sessionId, { status: 'idle', pendingApprovalCount: 0 })

		if (consumeReloadOnDone(runtime)) {
			void chatStore.loadSessionMessages(sessionId, {
				force: true,
				preserveStreaming: false
			})
		}

		// 必须在返回给 useSessionEvents 判定后台流释放之前同步触发，以维持多轮连续保活
		if (!payload.aborted && !alreadyClaimed) {
			chatStore.flushNextQueuedMessage(sessionId)
		}
	}

	function handleModelChanged(data: SseModelChangedData): void {
		catalogStore.patchSession(data.sessionId, {
			modelId: data.modelId,
			model: data.model,
			thinking: data.thinking
		})
	}

	function handlePermissionChanged(data: SsePermissionChangedData): void {
		catalogStore.patchSession(data.sessionId, {
			permissionPreset: data.preset,
			sandboxMode: data.sandboxMode,
			approvalPolicy: data.approvalPolicy,
			effectivePermissionPreset: data.effectivePreset
		})
	}

	function handleApprovalRequested(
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
	): void {
		if (!acceptDetailSeq(chatStore.ensureRuntime(sessionId), seq, epoch)) return
		const count = chatStore.addPendingApproval(sessionId, {
			approvalId: payload.approval_id,
			callId: payload.call_id,
			toolName: payload.tool_name,
			argsSummary: payload.args_summary,
			...(payload.target_mode ? { targetMode: payload.target_mode } : {}),
			reason: payload.reason,
			createdAt: payload.created_at,
			expiresAt: payload.expires_at
		})
		catalogStore.patchSession(sessionId, { pendingApprovalCount: count })
	}

	function handleApprovalResolved(
		sessionId: string,
		seq: number,
		payload: { approval_id: string; call_id: string; outcome: ApprovalOutcome },
		epoch?: string
	): void {
		if (!acceptDetailSeq(chatStore.ensureRuntime(sessionId), seq, epoch)) return
		const count = chatStore.resolvePendingApproval(sessionId, payload.approval_id)
		catalogStore.patchSession(sessionId, { pendingApprovalCount: count })
	}

	const detailHandlers: SessionEventHandlers = {
		getResumeCursor,
		shouldKeepAliveInBackground: shouldKeepStreamAlive,
		onSnapshot: handleSnapshot,
		onStatus: handleStatus,
		onAssistantDelta: handleAssistantDelta,
		onThinkingDelta: handleThinkingDelta,
		onToolStart: handleToolStart,
		onToolUpdate: acceptSeqOnly,
		onToolEnd: handleToolEnd,
		onQueue: acceptSeqOnly,
		onTitle: handleTitle,
		onModelChanged: handleModelChanged,
		onPermissionChanged: handlePermissionChanged,
		onApprovalRequested: handleApprovalRequested,
		onApprovalResolved: handleApprovalResolved,
		onError: handleError,
		onDone: handleDone
	}

	// ---- 用户级生命周期流（/api/events） ----

	/** 判断是否忽略当前用户级状态事件：已开独立流去重，或发送中过滤非 `done` 的 `idle` 抖动 */
	function shouldIgnoreUserStatus(
		data: UserSessionStatusEvent,
		options?: { hasOpenStream?: boolean }
	): boolean {
		if (options?.hasOpenStream) {
			return true
		}
		return chatStore.isSending(data.sessionId) && data.status === 'idle' && data.kind !== 'done'
	}

	/** 后台无明细流期间收到 `done`：按 `doneKey` 去重；若仍有本地待发消息则先标 `stale` 锚定边界再续发 */
	function handleBackgroundDone(data: UserSessionStatusEvent): void {
		const runtime = chatStore.ensureRuntime(data.sessionId)
		const { alreadyClaimed } = claimDoneKey(runtime, data.seq, data.epoch)
		if (data.aborted || alreadyClaimed || runtime.pendingQueue.length === 0) {
			return
		}
		markStaleAtBoundary(runtime, data.epoch ?? null, data.seq)
		chatStore.flushNextQueuedMessage(data.sessionId)
	}

	/**
	 * 处理用户级 SSE 推送的会话状态事件（绝不推进 `cursor`）。
	 */
	function handleUserSessionStatus(
		data: UserSessionStatusEvent,
		options?: { hasOpenStream?: boolean }
	): void {
		if (shouldIgnoreUserStatus(data, options)) {
			return
		}

		catalogStore.patchSession(data.sessionId, {
			status: data.status,
			...(data.lastError !== undefined ? { lastError: data.lastError } : {}),
			...(data.updatedAt ? { updatedAt: data.updatedAt } : {})
		})

		if (data.kind === 'done') {
			handleBackgroundDone(data)
		}
	}

	function handleUserSessionTitle(data: UserSessionTitleEvent): void {
		if (!data.title) return
		catalogStore.patchSession(data.sessionId, {
			title: data.title,
			...(data.updatedAt ? { updatedAt: data.updatedAt } : {})
		})
	}

	function handleUserSessionModel(data: UserSessionModelEvent): void {
		catalogStore.patchSession(data.sessionId, {
			modelId: data.modelId,
			model: data.model,
			thinking: data.thinking,
			...(data.updatedAt ? { updatedAt: data.updatedAt } : {})
		})
	}

	function handleUserSessionPermission(data: UserSessionPermissionEvent): void {
		catalogStore.patchSession(data.sessionId, {
			permissionPreset: data.preset,
			sandboxMode: data.sandboxMode,
			approvalPolicy: data.approvalPolicy,
			effectivePermissionPreset: data.effectivePreset,
			...(data.updatedAt ? { updatedAt: data.updatedAt } : {})
		})
	}

	function handleUserSessionApproval(data: UserSessionApprovalEvent): void {
		// 仅更新侧边栏待审批计数，绝不推进明细流 (epoch, seq) 游标
		catalogStore.patchSession(data.sessionId, {
			pendingApprovalCount: data.pendingCount,
			...(data.updatedAt ? { updatedAt: data.updatedAt } : {})
		})
	}

	return {
		detailHandlers,
		handleUserSessionStatus,
		handleUserSessionTitle,
		handleUserSessionModel,
		handleUserSessionPermission,
		handleUserSessionApproval
	}
}
