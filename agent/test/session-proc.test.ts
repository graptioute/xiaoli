// session-proc 的事件映射与 SessionProcRuntime 生命周期测试
//
// 不触网、不需要真实 key。覆盖：
//   - src/session/runtime/event-mapper.ts（流式增量、工具调用、stopReason 兜底）
//   - src/session/runtime/proc-runtime.ts（init、并发 prompt/steer、set_model、abort、shutdown）

import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { UpFrame } from '../src/protocol/frames.ts'
import { createEventMapper } from '../src/session/runtime/event-mapper.ts'
import {
	type ProcSessionHandle,
	type PromptImageInput,
	SessionProcRuntime,
} from '../src/session/runtime/proc-runtime.ts'
import { DEFAULT_MODEL_ERROR_MESSAGE, LENGTH_TRUNCATED_ERROR_MESSAGE } from '../src/session/shared.ts'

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

function createDeferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (err: Error) => void } {
	let resolve!: (value: T) => void
	let reject!: (err: Error) => void
	const promise = new Promise<T>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

function createFakeProcSession(overrides?: Partial<ProcSessionHandle>): ProcSessionHandle & {
	emit: (event: AgentSessionEvent) => void;
	disposed: boolean;
} {
	let listener: ((event: AgentSessionEvent) => void) | null = null
	const handle: ProcSessionHandle & { emit: (event: AgentSessionEvent) => void; disposed: boolean } = {
		disposed: false,
		emit: (event) => listener?.(event),
		subscribe: (cb) => {
			listener = cb
		},
		prompt: async () => undefined,
		abort: async () => undefined,
		switchModel: async () => undefined,
		dispose: () => {
			handle.disposed = true
		},
		...overrides,
	}
	return handle
}

const sampleInitFrame = {
	type: 'init' as const,
	session_id: 's-1',
	user_id: 'u-1',
	config: {
		cwd: '/tmp/w',
		agent_dir: '/tmp/a',
		session_dir: '/tmp/s',
		session_file: null,
	},
}

describe('SessionProcRuntime', () => {
	it('init 成功后发送 ready 并转发归一化事件，重复 init 被拒绝', async () => {
		const sent: UpFrame[] = []
		const exits: number[] = []
		const fake = createFakeProcSession()
		const runtime = new SessionProcRuntime({
			send: (frame) => sent.push(frame),
			exit: (code) => exits.push(code),
			pid: 4321,
			piVersion: 'test-1',
			createSession: async () => ({ session: fake, sessionFile: '/tmp/s/s-1.jsonl', piSessionId: 'pi-1' }),
		})

		await runtime.handleFrame(sampleInitFrame)
		assert.deepEqual(sent, [
			{ type: 'ready', pid: 4321, pi_version: 'test-1', session_file: '/tmp/s/s-1.jsonl', pi_session_id: 'pi-1' },
		])
		assert.deepEqual(exits, [])

		fake.emit(asEvent({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'hi' } }))
		assert.deepEqual(sent[1], { type: 'event', kind: 'assistant_delta', seq: 1, payload: { text: 'hi' } })

		await runtime.handleFrame(sampleInitFrame)
		assert.deepEqual(sent[2], { type: 'result', req_id: 'init', ok: false, error: 'session already initialized' })
	})

	it('init 失败时发送 result(ok: false) 并以退出码 1 退出', async () => {
		const sent: UpFrame[] = []
		const exits: number[] = []
		const runtime = new SessionProcRuntime({
			send: (frame) => sent.push(frame),
			exit: (code) => exits.push(code),
			createSession: async () => {
				throw new Error('boom')
			},
		})

		await runtime.handleFrame(sampleInitFrame)
		assert.deepEqual(sent, [{ type: 'result', req_id: 'init', ok: false, error: 'boom' }])
		assert.deepEqual(exits, [1])
	})

	it('并发 prompt (steer) 期间任一任务未结束时拒绝 set_model，且 shutdown 等待全部完成', async () => {
		const sent: UpFrame[] = []
		const exits: number[] = []
		const p1 = createDeferred()
		const p2 = createDeferred()
		const prompts: Array<{ text: string; streamingBehavior?: 'steer' | 'followUp' }> = []
		let idx = 0
		const fake = createFakeProcSession({
			prompt: async (text, opts) => {
				prompts.push({ text, streamingBehavior: opts?.streamingBehavior })
				return idx++ === 0 ? p1.promise : p2.promise
			},
		})
		const runtime = new SessionProcRuntime({
			send: (frame) => sent.push(frame),
			exit: (code) => exits.push(code),
			createSession: async () => ({ session: fake, sessionFile: 'f.jsonl', piSessionId: 'pi-2' }),
		})

		await runtime.handleFrame(sampleInitFrame)
		await runtime.handleFrame({ type: 'prompt', req_id: 'r1', text: 'first' })
		await runtime.handleFrame({ type: 'prompt', req_id: 'r2', text: 'second', behavior: 'steer' })

		assert.deepEqual(prompts, [
			{ text: 'first', streamingBehavior: undefined },
			{ text: 'second', streamingBehavior: 'steer' },
		])

		// 第一条先完成，第二条仍在运行
		p1.resolve()
		await new Promise((r) => setImmediate(r))

		await runtime.handleFrame({
			type: 'set_model',
			req_id: 'm1',
			model_config: { provider: 'deepseek', model: 'deepseek-chat' },
		})
		assert.deepEqual(sent.find((f) => f.type === 'result' && f.req_id === 'm1'), {
			type: 'result',
			req_id: 'm1',
			ok: false,
			error: 'cannot switch model while a turn is running',
		})

		const shutdownPromise = runtime.handleFrame({ type: 'shutdown', req_id: 'sd' })
		await new Promise((r) => setImmediate(r))
		assert.equal(fake.disposed, false)
		assert.deepEqual(exits, [])

		p2.resolve()
		await shutdownPromise
		assert.equal(fake.disposed, true)
		assert.deepEqual(exits, [0])
		assert.deepEqual(sent.at(-1), { type: 'result', req_id: 'sd', ok: true })
	})

	it('空闲时允许 set_model 与 abort，并明确拒绝不支持的 compact 帧', async () => {
		const sent: UpFrame[] = []
		const switched: string[] = []
		let aborted = 0
		const fake = createFakeProcSession({
			switchModel: async (spec) => {
				switched.push(`${spec.provider}/${spec.model}`)
			},
			abort: async () => {
				aborted++
			},
		})
		const runtime = new SessionProcRuntime({
			send: (frame) => sent.push(frame),
			exit: () => undefined,
			createSession: async () => ({ session: fake, sessionFile: 'f.jsonl', piSessionId: 'pi-3' }),
		})

		await runtime.handleFrame(sampleInitFrame)
		await runtime.handleFrame({
			type: 'set_model',
			req_id: 'm-ok',
			model_config: { provider: 'deepseek', model: 'deepseek-reasoner' },
		})
		await runtime.handleFrame({ type: 'abort', req_id: 'a1' })
		await runtime.handleFrame({ type: 'compact', req_id: 'c1' })

		assert.deepEqual(switched, ['deepseek/deepseek-reasoner'])
		assert.equal(aborted, 1)
		assert.deepEqual(sent.slice(1), [
			{ type: 'result', req_id: 'm-ok', ok: true },
			{ type: 'result', req_id: 'a1', ok: true },
			{ type: 'result', req_id: 'c1', ok: false, error: 'unsupported frame: compact' },
		])
	})

	it('附件处理：视觉模型附带 images，非视觉模型仅传文本附件块，并透传 steer', async () => {
		const cwd = mkdtempSync(join(tmpdir(), 'xiaoli-proc-att-'))
		try {
			const imgRel = '.xiaoli/uploads/att-1/pic.png'
			mkdirSync(join(cwd, '.xiaoli', 'uploads', 'att-1'), { recursive: true })
			const imgBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
			writeFileSync(join(cwd, imgRel), imgBytes)

			const att = {
				id: 'att-1',
				name: 'pic.png',
				path: imgRel,
				mime: 'image/png',
				size: imgBytes.length,
				kind: 'image' as const,
			}

			const calls: Array<{ text: string; images?: PromptImageInput[]; behavior?: 'steer' | 'followUp' }> = []
			let allowImages = true
			const sent: UpFrame[] = []
			const fake = createFakeProcSession({
				supportsImageInput: () => allowImages,
				prompt: async (text, opts) => {
					calls.push({ text, images: opts?.images, behavior: opts?.streamingBehavior })
				},
			})

			const runtime = new SessionProcRuntime({
				send: (frame) => sent.push(frame),
				exit: () => undefined,
				createSession: async () => ({ session: fake, sessionFile: 'f.jsonl', piSessionId: 'pi-att' }),
			})

			await runtime.handleFrame({
				type: 'init',
				session_id: 's-att',
				user_id: 'u-1',
				config: { cwd, agent_dir: cwd, session_dir: cwd, session_file: null },
			})

			await runtime.handleFrame({
				type: 'prompt',
				req_id: 'p-vision',
				text: '描述图片',
				attachments: [att],
				behavior: 'steer',
			})
			await new Promise((r) => setTimeout(r, 20))

			allowImages = false
			await runtime.handleFrame({
				type: 'prompt',
				req_id: 'p-text-only',
				text: '降级读取',
				attachments: [att],
			})
			await new Promise((r) => setTimeout(r, 20))

			assert.equal(calls.length, 2)
			assert.equal(calls[0]?.behavior, 'steer')
			assert.ok(calls[0]?.text.includes('<xiaoli-attachments version="1">'))
			assert.deepEqual(calls[0]?.images, [
				{ type: 'image', data: imgBytes.toString('base64'), mimeType: 'image/png' },
			])
			assert.equal(calls[1]?.images, undefined)
			assert.ok(calls[1]?.text.includes('<xiaoli-attachments version="1">'))
			assert.deepEqual(sent.find((f) => f.type === 'result' && f.req_id === 'p-vision'), {
				type: 'result',
				req_id: 'p-vision',
				ok: true,
			})
			assert.deepEqual(sent.find((f) => f.type === 'result' && f.req_id === 'p-text-only'), {
				type: 'result',
				req_id: 'p-text-only',
				ok: true,
			})
		} finally {
			rmSync(cwd, { recursive: true, force: true })
		}
	})
})
