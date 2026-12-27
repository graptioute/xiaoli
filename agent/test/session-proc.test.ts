// session-proc 的事件映射测试
//
// 不触网、不需要真实 key。直接测试 src/session/event-mapper.ts 的真实实现，
// 包括流式增量、工具调用、以及终端 stopReason（length / error）的兜底映射。

import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {AgentSessionEvent} from '@earendil-works/pi-coding-agent'
import {
	createEventMapper,
	DEFAULT_MODEL_ERROR_MESSAGE,
	LENGTH_TRUNCATED_ERROR_MESSAGE,
} from '../src/session/event-mapper.ts'

function asEvent(raw: Record<string, unknown>): AgentSessionEvent {
	return raw as unknown as AgentSessionEvent
}

describe('pi 事件到平台事件的映射', () => {
	it('文本增量映射为 assistant_delta', () => {
		const mapEvent = createEventMapper()
		assert.deepEqual(
			mapEvent(asEvent({
				type: 'message_update',
				assistantMessageEvent: { type: 'text_delta', delta: '你' },
			})),
			[{ kind: 'assistant_delta', payload: { text: '你' } }],
		)
	})

	it('思考增量映射为 thinking_delta', () => {
		const mapEvent = createEventMapper()
		assert.deepEqual(
			mapEvent(asEvent({
				type: 'message_update',
				assistantMessageEvent: { type: 'thinking_delta', delta: '先想一下' },
			})),
			[{ kind: 'thinking_delta', payload: { text: '先想一下' } }],
		)
	})

	it('消息开始与正常结束不产生平台事件', () => {
		const mapEvent = createEventMapper()
		assert.deepEqual(mapEvent(asEvent({ type: 'message_start', message: { role: 'assistant' } })), [])
		assert.deepEqual(
			mapEvent(asEvent({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } })),
			[],
		)
	})

	it('工具执行三阶段与队列更新各有对应事件', () => {
		const mapEvent = createEventMapper()
		assert.equal(
			mapEvent(asEvent({ type: 'tool_execution_start', toolCallId: 'c1', toolName: 'bash', args: { command: 'ls' } }))[0]?.kind,
			'tool_start',
		)
		assert.equal(
			mapEvent(asEvent({ type: 'tool_execution_update', toolCallId: 'c1', toolName: 'bash' }))[0]?.kind,
			'tool_update',
		)
		assert.equal(
			mapEvent(asEvent({ type: 'tool_execution_end', toolCallId: 'c1', toolName: 'bash', isError: false, result: 'ok' }))[0]?.kind,
			'tool_end',
		)
		assert.deepEqual(
			mapEvent(asEvent({ type: 'queue_update', steering: ['s1'], followUp: ['f1'] })),
			[{ kind: 'queue', payload: { steering: ['s1'], follow_up: ['f1'] } }],
		)
	})

	it('agent_start 与 agent_settled 正确映射，agent_end 不直接结束', () => {
		const mapEvent = createEventMapper()
		assert.deepEqual(
			mapEvent(asEvent({ type: 'agent_start' })),
			[{ kind: 'status', payload: { state: 'running' } }],
		)
		// agent_end 可能还有自动重试或排队任务，不能当作本轮结束
		assert.deepEqual(mapEvent(asEvent({ type: 'agent_end', messages: [], willRetry: false })), [])
		assert.deepEqual(
			mapEvent(asEvent({ type: 'agent_settled', aborted: false })),
			[{ kind: 'done', payload: { aborted: false } }],
		)
	})

	it('未知事件不产生平台事件', () => {
		const mapEvent = createEventMapper()
		assert.deepEqual(mapEvent(asEvent({ type: 'turn_start' })), [])
		assert.deepEqual(mapEvent(asEvent({ type: 'something_new' })), [])
	})

	it('stopReason=length 在 agent_settled 前发出截断 error 事件', () => {
		const mapEvent = createEventMapper()
		assert.deepEqual(
			mapEvent(asEvent({ type: 'message_end', message: { role: 'assistant', stopReason: 'length' } })),
			[],
		)
		assert.deepEqual(
			mapEvent(asEvent({ type: 'agent_settled', aborted: false })),
			[
				{ kind: 'error', payload: { message: LENGTH_TRUNCATED_ERROR_MESSAGE, retryable: false } },
				{ kind: 'done', payload: { aborted: false } },
			],
		)
	})

	it('stopReason=length 之后恢复为 stop 时不误报 error', () => {
		const mapEvent = createEventMapper()
		assert.deepEqual(
			mapEvent(asEvent({ type: 'message_end', message: { role: 'assistant', stopReason: 'length' } })),
			[],
		)
		assert.deepEqual(
			mapEvent(asEvent({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } })),
			[],
		)
		assert.deepEqual(
			mapEvent(asEvent({ type: 'agent_settled', aborted: false })),
			[{ kind: 'done', payload: { aborted: false } }],
		)
	})

	it('stopReason=error 在 agent_settled 前发出 error 事件（含默认文案兜底）', () => {
		const mapEvent = createEventMapper()
		assert.deepEqual(
			mapEvent(asEvent({
				type: 'message_end',
				message: { role: 'assistant', stopReason: 'error', errorMessage: '  rate limited  ' },
			})),
			[],
		)
		assert.deepEqual(
			mapEvent(asEvent({ type: 'agent_settled', aborted: false })),
			[
				{ kind: 'error', payload: { message: 'rate limited', retryable: false } },
				{ kind: 'done', payload: { aborted: false } },
			],
		)

		assert.deepEqual(
			mapEvent(asEvent({ type: 'message_end', message: { role: 'assistant', stopReason: 'error' } })),
			[],
		)
		assert.deepEqual(
			mapEvent(asEvent({ type: 'agent_settled', aborted: false })),
			[
				{ kind: 'error', payload: { message: DEFAULT_MODEL_ERROR_MESSAGE, retryable: false } },
				{ kind: 'done', payload: { aborted: false } },
			],
		)
	})

	it('stopReason=error 后自动重试成功时不误报 error', () => {
		const mapEvent = createEventMapper()
		mapEvent(asEvent({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: '502' } }))
		mapEvent(asEvent({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } }))
		assert.deepEqual(
			mapEvent(asEvent({ type: 'agent_settled', aborted: false })),
			[{ kind: 'done', payload: { aborted: false } }],
		)
	})

	it('主动 abort 时即使此前出现 length 也不补发 error', () => {
		const mapEvent = createEventMapper()
		mapEvent(asEvent({ type: 'message_end', message: { role: 'assistant', stopReason: 'length' } }))
		assert.deepEqual(
			mapEvent(asEvent({ type: 'agent_settled', aborted: true })),
			[{ kind: 'done', payload: { aborted: true } }],
		)
	})

	it('done 事件附带最近一次 assistant 消息的 provider 与 model 并按轮次重置', () => {
		const mapEvent = createEventMapper()
		mapEvent(asEvent({ type: 'agent_start' }))
		mapEvent(asEvent({
			type: 'message_end',
			message: { role: 'assistant', stopReason: 'stop', provider: 'deepseek', model: 'deepseek-chat' },
		}))
		assert.deepEqual(
			mapEvent(asEvent({ type: 'agent_settled', aborted: false })),
			[{ kind: 'done', payload: { aborted: false, provider: 'deepseek', model: 'deepseek-chat' } }],
		)
		assert.deepEqual(
			mapEvent(asEvent({ type: 'agent_settled', aborted: false })),
			[{ kind: 'done', payload: { aborted: false } }],
		)
	})
})
