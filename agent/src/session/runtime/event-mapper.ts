// pi AgentSessionEvent 到平台统一 EventKind 的归一化映射（含终态 stopReason 兜底）
import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import type { EventKind } from '../../protocol/protocol.ts'
import { DEFAULT_MODEL_ERROR_MESSAGE, LENGTH_TRUNCATED_ERROR_MESSAGE, summarizeValue } from '../shared.ts'

/** 归一化后的单条平台事件 */
export type MappedEvent = {
	kind: EventKind;
	payload: unknown;
};

/**
 * 创建带状态的事件映射器。
 * message_end 中的 error / length 暂存到 agent_settled 再统一发出，
 * 避免 pi 自动重试、压缩恢复或截断工具调用恢复时产生误报。
 */
export function createEventMapper(): (event: AgentSessionEvent) => MappedEvent[] {
	let pendingTerminalError: { message: string; retryable: boolean } | null = null
	let lastProvider: string | null = null
	let lastModel: string | null = null

	return (event: AgentSessionEvent): MappedEvent[] => {
		switch (event.type) {
			case 'agent_start':
				// 每轮开始时清空上一轮残留的终态错误与模型信息
				pendingTerminalError = null
				lastProvider = null
				lastModel = null
				return [{ kind: 'status', payload: { state: 'running' } }]

			case 'message_end': {
				const msg = event.message
				if (msg && typeof msg === 'object' && msg.role === 'assistant') {
					const raw = msg as unknown as Record<string, unknown>
					if (typeof raw.provider === 'string' && raw.provider.length > 0) {
						lastProvider = raw.provider
					}
					if (typeof raw.model === 'string' && raw.model.length > 0) {
						lastModel = raw.model
					}
					if (raw.stopReason === 'error') {
						// 暂存终态错误，等 agent_settled 再决定是否发出，避免自动重试期间误报
						const errText =
							typeof raw.errorMessage === 'string' && raw.errorMessage.trim().length > 0
								? raw.errorMessage.trim()
								: DEFAULT_MODEL_ERROR_MESSAGE
						pendingTerminalError = { message: errText, retryable: false }
					} else if (raw.stopReason === 'length') {
						pendingTerminalError = { message: LENGTH_TRUNCATED_ERROR_MESSAGE, retryable: false }
					} else {
						// 后续 assistant 消息正常结束时清除之前的暂存错误（说明已从重试/截断恢复）
						pendingTerminalError = null
					}
				}
				return []
			}

			case 'agent_settled': {
				// 先快照再重置，避免本轮状态泄漏到下一轮
				const terminalError = pendingTerminalError
				const provider = lastProvider
				const model = lastModel
				pendingTerminalError = null
				lastProvider = null
				lastModel = null
				const doneEvent: MappedEvent = {
					kind: 'done',
					payload: {
						aborted: event.aborted,
						...(provider ? { provider } : {}),
						...(model ? { model } : {}),
					},
				}
				// 主动 abort 时即使此前出现过 length / error 也不再补发错误事件
				if (!event.aborted && terminalError) {
					return [{ kind: 'error', payload: terminalError }, doneEvent]
				}
				return [doneEvent]
			}

			case 'message_update': {
				const inner = event.assistantMessageEvent
				if (inner.type === 'text_delta') {
					return [{ kind: 'assistant_delta', payload: { text: inner.delta } }]
				}
				if (inner.type === 'thinking_delta') {
					return [{ kind: 'thinking_delta', payload: { text: inner.delta } }]
				}
				return []
			}

			case 'tool_execution_start':
				return [
					{
						kind: 'tool_start',
						payload: { call_id: event.toolCallId, name: event.toolName, args: summarizeValue(event.args) },
					},
				]

			case 'tool_execution_update':
				return [
					{
						kind: 'tool_update',
						payload: { call_id: event.toolCallId, name: event.toolName },
					},
				]

			case 'tool_execution_end':
				return [
					{
						kind: 'tool_end',
						payload: {
							call_id: event.toolCallId,
							name: event.toolName,
							is_error: event.isError,
							duration_ms: event.durationMs ?? null,
							result: summarizeValue(event.result),
						},
					},
				]

			case 'queue_update':
				return [{ kind: 'queue', payload: { steering: event.steering, follow_up: event.followUp } }]

			default:
				return []
		}
	}
}
