/**
 * 消息列表与 AssistantPart 纯操作集合（零 Vue / Pinia / `@/` 依赖）。
 */
import type { AssistantPart, ChatMessage, MessageAttachment, MessageBehavior } from '@/api/types.ts'
import type { DeltaChunk } from '../types.ts'
import { createId } from '../utils.ts'

/** 返回消息列表末尾仍处于 `streaming` 状态的 assistant 消息 */
export function getStreamingTail(messages: readonly ChatMessage[] | undefined): ChatMessage | null {
	const last = messages?.[messages.length - 1]
	return last && last.role === 'assistant' && last.streaming ? last : null
}

/** 查找末尾正在流式输出的 assistant 消息，不存在时创建并追加一条 */
export function ensureStreamingTail(messages: ChatMessage[]): ChatMessage {
	const existing = getStreamingTail(messages)
	if (existing) {
		return existing
	}

	const msg: ChatMessage = {
		id: createId(),
		role: 'assistant',
		createdAt: new Date().toISOString(),
		parts: [],
		streaming: true
	}
	messages.push(msg)
	return msg
}

/** 将同一帧内按序合并好的增量 chunk 批量写入末尾的流式 assistant 消息 */
export function appendChunksToMessages(
	messages: ChatMessage[],
	chunks: readonly DeltaChunk[]
): void {
	if (chunks.length === 0) return
	const msg = ensureStreamingTail(messages)
	const parts = msg.parts!
	for (const chunk of chunks) {
		const tail = parts[parts.length - 1]
		if (tail && tail.type === chunk.kind) {
			tail.text += chunk.text
		} else {
			parts.push({ type: chunk.kind, text: chunk.text })
		}
	}
}

/** 乐观追加一条用户消息 */
export function appendOptimisticUserMessage(
	messages: ChatMessage[],
	text: string,
	behavior: MessageBehavior,
	idFactory: () => string = createId,
	nowIso: string = new Date().toISOString(),
	attachments?: MessageAttachment[]
): ChatMessage {
	const msg: ChatMessage = {
		id: idFactory(),
		role: 'user',
		createdAt: nowIso,
		text,
		...(attachments && attachments.length > 0 ? { attachments } : {}),
		behavior
	}
	messages.push(msg)
	return msg
}

/** 追加一条 running 工具调用卡片 */
export function appendToolStartPart(
	messages: ChatMessage[],
	payload: { call_id: string; name: string; args: unknown }
): void {
	const msg = ensureStreamingTail(messages)
	msg.parts!.push({
		type: 'tool',
		callId: payload.call_id,
		name: payload.name,
		args: payload.args,
		status: 'running',
		durationMs: null,
		result: null
	})
}

/** 倒序按 `callId` 回填工具执行结果；未命中时兜底追加一条 */
export function applyToolEndPart(
	messages: ChatMessage[],
	payload: {
		call_id: string
		name: string
		is_error: boolean
		duration_ms: number | null
		result: unknown
	}
): void {
	const msg = ensureStreamingTail(messages)
	const parts = msg.parts!
	const target = parts.findLast(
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

/** 追加错误 part 并立即结束当前流式气泡 */
export function appendErrorAndStopStreaming(messages: ChatMessage[], message: string): void {
	const assistant = ensureStreamingTail(messages)
	assistant.parts!.push({ type: 'error', message })
	assistant.streaming = false
}

/**
 * 结束末尾 assistant 消息的流式态（防幽灵流式气泡）。
 * 若 `options.aborted` 为 true，即使末尾 assistant 消息已结束流式也补标 `aborted = true`。
 */
export function endStreamingTail(
	messages: ChatMessage[] | undefined,
	options?: { aborted?: boolean; provider?: string; model?: string }
): void {
	const last = messages?.[messages.length - 1]
	if (!last || last.role !== 'assistant') return
	if (last.streaming) {
		last.streaming = false
	}
	if (options?.aborted) {
		last.aborted = true
	}
	if (options?.provider) {
		last.provider = options.provider
	}
	if (options?.model) {
		last.model = options.model
	}
}

/** 合并最新一页历史消息：仅在允许保留且会话仍在运行时保留并发到达的本地流式尾消息 */
export function mergeLatestHistoryPage(
	existing: readonly ChatMessage[],
	pageMessages: ChatMessage[],
	canPreserveStreaming: boolean
): ChatMessage[] {
	const tail = canPreserveStreaming ? getStreamingTail(existing) : null
	return tail ? [...pageMessages, tail] : pageMessages
}

/** 向上翻页合并更早的历史消息并按 ID 去重 */
export function prependOlderHistoryPage(
	existing: readonly ChatMessage[],
	pageMessages: readonly ChatMessage[]
): ChatMessage[] {
	const existingIds = new Set(existing.map((m) => m.id))
	const older = pageMessages.filter((m) => !existingIds.has(m.id))
	return [...older, ...existing]
}
