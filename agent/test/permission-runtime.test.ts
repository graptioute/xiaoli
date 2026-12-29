import type { ExtensionAPI, ToolCallEvent, ToolCallEventResult } from '@earendil-works/pi-coding-agent'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { UpFrame } from '../src/protocol/frames.ts'
import type { PendingApprovalPayload } from '../src/protocol/protocol.ts'
import {
	checkWorkspaceWritePath,
	createPermissionExtension,
	PermissionRuntime,
} from '../src/session/runtime/permission-runtime.ts'
import { type ProcSessionHandle, SessionProcRuntime } from '../src/session/runtime/proc-runtime.ts'

function makeTempDir(prefix: string): string {
	return mkdtempSync(join(tmpdir(), prefix))
}

describe('checkWorkspaceWritePath', () => {
	it('允许工作区内已存在或尚未创建的普通文件，拒绝空路径', () => {
		const ws = makeTempDir('xiaoli-ws-')
		try {
			assert.equal(checkWorkspaceWritePath(ws, 'src/index.ts').allowed, true)
			assert.equal(checkWorkspaceWritePath(ws, join(ws, 'nested', 'new-file.txt')).allowed, true)
			assert.equal(checkWorkspaceWritePath(ws, '   ').allowed, false)
		} finally {
			rmSync(ws, { recursive: true, force: true })
		}
	})

	it('拒绝 ../ 越界、前缀撞名目录和 .pi/extensions 目录', () => {
		const base = makeTempDir('xiaoli-base-')
		const ws = join(base, 'ws-a')
		const sibling = join(base, 'ws-a-2')
		mkdirSync(ws, { recursive: true })
		mkdirSync(sibling, { recursive: true })
		try {
			assert.equal(checkWorkspaceWritePath(ws, '../ws-a-2/secret.txt').allowed, false)
			assert.equal(checkWorkspaceWritePath(ws, join(sibling, 'file.txt')).allowed, false)
			assert.equal(checkWorkspaceWritePath(ws, '.pi/extensions/evil.ts').allowed, false)
			assert.equal(checkWorkspaceWritePath(ws, '.pi/skills/my-skill/SKILL.md').allowed, true)
		} finally {
			rmSync(base, { recursive: true, force: true })
		}
	})

	it('拒绝通过符号链接指向工作区外的路径', () => {
		const base = makeTempDir('xiaoli-sym-')
		const ws = join(base, 'ws')
		const outside = join(base, 'outside')
		mkdirSync(ws, { recursive: true })
		mkdirSync(outside, { recursive: true })
		writeFileSync(join(outside, 'target.txt'), 'secret')
		const linkPath = join(ws, 'escape')
		try {
			symlinkSync(outside, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
			const check = checkWorkspaceWritePath(ws, join(linkPath, 'target.txt'))
			assert.equal(check.allowed, false)
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code
			if (code !== 'EPERM') {
				throw err
			}
		} finally {
			rmSync(base, { recursive: true, force: true })
		}
	})
})

function createMockExtensionHarness(
	runtime: PermissionRuntime,
	cwd: string,
	tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean } }> = [],
) {
	const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => Promise<unknown> | unknown>>()
	const fakeApi = {
		on: (eventName: string, handler: (event: unknown, ctx: unknown) => Promise<unknown> | unknown) => {
			const list = handlers.get(eventName) ?? []
			list.push(handler)
			handlers.set(eventName, list)
			return () => undefined
		},
		getAllTools: () => tools,
	} as unknown as ExtensionAPI

	createPermissionExtension(runtime, cwd)(fakeApi)

	return {
		async emitBeforeAgentStart() {
			const event = {
				type: 'before_agent_start',
				systemPrompt: '',
				systemPromptOptions: { sections: {} as Record<string, string> },
			}
			for (const h of handlers.get('before_agent_start') ?? []) {
				await h(event, {})
			}
			return event.systemPromptOptions.sections['permission_policy'] ?? ''
		},
		async emitToolCall(
			event: Partial<ToolCallEvent> & { toolName: string; toolCallId: string; input: Record<string, unknown> },
			signal?: AbortSignal,
		): Promise<ToolCallEventResult | undefined> {
			for (const h of handlers.get('tool_call') ?? []) {
				const res = (await h({ type: 'tool_call', ...event }, { signal })) as ToolCallEventResult | undefined
				if (res !== undefined) {
					return res
				}
			}
			return undefined
		},
	}
}

describe('PermissionRuntime & pi extension', () => {
	it('read-only 放行 read，拦截 write/edit/bash 并支持单次允许与拒绝', async () => {
		const ws = makeTempDir('xiaoli-ro-')
		const events: Array<{ kind: string; payload: unknown }> = []
		const perm = new PermissionRuntime({
			cwd: ws,
			initialConfig: { preset: 'read-only', sandbox_mode: 'read-only', approval_policy: 'ask' },
			emitEvent: (kind, payload) => events.push({ kind, payload }),
		})
		const harness = createMockExtensionHarness(perm, ws)

		try {
			const promptText = await harness.emitBeforeAgentStart()
			assert.match(promptText, /read-only/)

			const readRes = await harness.emitToolCall({
				toolName: 'read',
				toolCallId: 'c-read',
				input: { path: 'a.txt' },
			})
			assert.equal(readRes, undefined)
			assert.equal(events.length, 0)

			// 发起 write 并批准 allowed-once
			const writePromise = harness.emitToolCall({
				toolName: 'write',
				toolCallId: 'c-write',
				input: { path: 'a.txt', content: 'hi' },
			})
			const req1 = events[0]?.payload as PendingApprovalPayload
			assert.equal(events[0]?.kind, 'approval_requested')
			assert.equal(req1.tool_name, 'write')
			assert.equal(req1.target_mode, 'workspace-write')
			assert.equal(perm.resolveApproval(req1.approval_id, 'allowed-once'), true)
			assert.equal(await writePromise, undefined)
			assert.equal(events[1]?.kind, 'approval_resolved')

			// 发起 bash 并拒绝
			const bashPromise = harness.emitToolCall({
				toolName: 'bash',
				toolCallId: 'c-bash',
				input: { command: 'rm -rf foo' },
			})
			const req2 = events[2]?.payload as PendingApprovalPayload
			assert.equal(perm.resolveApproval(req2.approval_id, 'rejected'), true)
			const bashRes = await bashPromise
			assert.equal(bashRes?.block, true)
			assert.match(bashRes?.reason ?? '', /\[sandbox-denied\]/)
		} finally {
			rmSync(ws, { recursive: true, force: true })
		}
	})

	it('workspace-write 放行工作区内写入，越界写入触发审批；danger-full-access 全放行', async () => {
		const base = makeTempDir('xiaoli-ww-')
		const ws = join(base, 'ws')
		mkdirSync(ws, { recursive: true })
		const events: Array<{ kind: string; payload: unknown }> = []
		const perm = new PermissionRuntime({
			cwd: ws,
			initialConfig: { preset: 'workspace-write', sandbox_mode: 'workspace-write', approval_policy: 'ask' },
			emitEvent: (kind, payload) => events.push({ kind, payload }),
		})
		const harness = createMockExtensionHarness(perm, ws)

		try {
			const insideRes = await harness.emitToolCall({
				toolName: 'edit',
				toolCallId: 'c-in',
				input: { path: 'inside.txt' },
			})
			assert.equal(insideRes, undefined)
			assert.equal(events.length, 0)

			const outsidePromise = harness.emitToolCall({
				toolName: 'write',
				toolCallId: 'c-out',
				input: { path: '../outside.txt' },
			})
			const req = events[0]?.payload as PendingApprovalPayload
			assert.equal(req.target_mode, 'danger-full-access')
			perm.resolveApproval(req.approval_id, 'rejected')
			const outsideRes = await outsidePromise
			assert.equal(outsideRes?.block, true)

			// 切换为 danger-full-access 后越界写入直接放行
			perm.setConfig({ preset: 'danger-full-access', sandbox_mode: 'danger-full-access', approval_policy: 'never' })
			const fullRes = await harness.emitToolCall({
				toolName: 'write',
				toolCallId: 'c-full',
				input: { path: '../outside.txt' },
			})
			assert.equal(fullRes, undefined)
		} finally {
			rmSync(base, { recursive: true, force: true })
		}
	})

	it('approval_policy=never 确定性拒绝且不发送 approval_requested', async () => {
		const ws = makeTempDir('xiaoli-never-')
		const events: Array<{ kind: string; payload: unknown }> = []
		const perm = new PermissionRuntime({
			cwd: ws,
			initialConfig: { preset: 'read-only', sandbox_mode: 'read-only', approval_policy: 'never' },
			emitEvent: (kind, payload) => events.push({ kind, payload }),
		})
		const harness = createMockExtensionHarness(perm, ws)

		try {
			const res = await harness.emitToolCall({
				toolName: 'write',
				toolCallId: 'c-1',
				input: { path: 'a.txt' },
			})
			assert.equal(res?.block, true)
			assert.equal(events.length, 0)
		} finally {
			rmSync(ws, { recursive: true, force: true })
		}
	})

	it('审批超时按 unavailable 自动拒绝，signal abort 按 cancelled 取消', async () => {
		const ws = makeTempDir('xiaoli-timeout-')
		const perm = new PermissionRuntime({
			cwd: ws,
			initialConfig: { preset: 'read-only', sandbox_mode: 'read-only', approval_policy: 'ask' },
			approvalTimeoutMs: 30,
			emitEvent: () => undefined,
		})
		try {
			const timedOut = await perm.requestApproval({
				callId: 'c-to',
				toolName: 'bash',
				argsSummary: { command: 'ls' },
				reason: 'timeout test',
			})
			assert.equal(timedOut, 'unavailable')

			const ac = new AbortController()
			const pending = perm.requestApproval({
				callId: 'c-ab',
				toolName: 'bash',
				argsSummary: { command: 'sleep 1' },
				reason: 'abort test',
				signal: ac.signal,
			})
			ac.abort()
			assert.equal(await pending, 'cancelled')
		} finally {
			rmSync(ws, { recursive: true, force: true })
		}
	})
})

describe('SessionProcRuntime permission commands', () => {
	it('支持空闲切换 set_permission，运行中拒绝，且支持 approval_response', async () => {
		const sent: UpFrame[] = []
		let activePermRuntime: PermissionRuntime | null = null
		let resolvePrompt: (() => void) | null = null

		const fake: ProcSessionHandle = {
			subscribe: () => undefined,
			prompt: () =>
				new Promise<void>((resolve) => {
					resolvePrompt = resolve
				}),
			abort: async () => {
				resolvePrompt?.()
			},
			switchModel: async () => undefined,
			dispose: () => undefined,
		}

		const runtime = new SessionProcRuntime({
			send: (frame) => sent.push(frame),
			exit: () => undefined,
			createSession: async (_cfg, permRuntime) => {
				activePermRuntime = permRuntime
				return { session: fake, sessionFile: 'f.jsonl', piSessionId: 'pi-p' }
			},
		})

		await runtime.handleFrame({
			type: 'init',
			session_id: 's-p',
			user_id: 'u-1',
			config: { cwd: tmpdir(), agent_dir: tmpdir(), session_dir: tmpdir(), session_file: null },
		})

		await runtime.handleFrame({
			type: 'set_permission',
			req_id: 'sp-1',
			permission_config: { preset: 'read-only', sandbox_mode: 'read-only', approval_policy: 'ask' },
		})
		assert.deepEqual(sent.find((f) => f.type === 'result' && f.req_id === 'sp-1'), {
			type: 'result',
			req_id: 'sp-1',
			ok: true,
		})

		// 启动 prompt 后拒绝 set_permission
		await runtime.handleFrame({ type: 'prompt', req_id: 'p-1', text: 'hello' })
		await runtime.handleFrame({
			type: 'set_permission',
			req_id: 'sp-2',
			permission_config: { preset: 'danger-full-access', sandbox_mode: 'danger-full-access', approval_policy: 'never' },
		})
		assert.deepEqual(sent.find((f) => f.type === 'result' && f.req_id === 'sp-2'), {
			type: 'result',
			req_id: 'sp-2',
			ok: false,
			error: 'cannot switch permission while a turn is running',
		})

		// 挂起审批并经 approval_response 唤醒，重复响应报错
		const approvalPromise = activePermRuntime!.requestApproval({
			callId: 'call-1',
			toolName: 'write',
			argsSummary: { path: 'x.txt' },
			reason: 'test',
		})
		const asked = sent.find((f) => f.type === 'event' && f.kind === 'approval_requested')
		const approvalId = (asked as { payload: PendingApprovalPayload }).payload.approval_id

		await runtime.handleFrame({
			type: 'approval_response',
			req_id: 'ar-1',
			approval_id: approvalId,
			outcome: 'allowed-once',
		})
		assert.equal(await approvalPromise, 'allowed-once')
		assert.deepEqual(sent.find((f) => f.type === 'result' && f.req_id === 'ar-1'), {
			type: 'result',
			req_id: 'ar-1',
			ok: true,
		})

		await runtime.handleFrame({
			type: 'approval_response',
			req_id: 'ar-2',
			approval_id: approvalId,
			outcome: 'rejected',
		})
		assert.deepEqual(sent.find((f) => f.type === 'result' && f.req_id === 'ar-2'), {
			type: 'result',
			req_id: 'ar-2',
			ok: false,
			error: 'approval request not found or already resolved',
		})

		await runtime.handleFrame({ type: 'abort', req_id: 'ab-1' })
	})
})
