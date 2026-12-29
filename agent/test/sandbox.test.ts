import type { BashOperations, ExtensionAPI, ExtensionToolContext, ToolCallEvent, ToolCallEventResult } from '@earendil-works/pi-coding-agent'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { PendingApprovalPayload } from '../src/protocol/protocol.ts'
import {
	extendParametersWithEscalation,
	isStrictlyWider,
	stripEscalationArgs,
	validateEscalationArgs,
} from '../src/session/runtime/escalation.ts'
import {
	createPermissionExtension,
	PermissionRuntime,
	renderPermissionPolicyPrompt,
	resolveCanonicalPath,
} from '../src/session/runtime/permission-runtime.ts'
import {
	buildBwrapArgv,
	createBwrapBashOperations,
	formatSandboxDenialHint,
	isLikelySandboxDenial,
	resolveSandboxBackend,
	SANDBOX_UNAVAILABLE,
	SandboxUnavailableError,
} from '../src/session/runtime/sandbox.ts'
import { createSandboxedTools } from '../src/session/runtime/sandboxed-tools.ts'

function makeTempDir(prefix: string): string {
	return mkdtempSync(join(tmpdir(), prefix))
}

describe('escalation helpers', () => {
	it('validates paired sandbox_permissions and justification arguments', () => {
		assert.deepEqual(validateEscalationArgs(undefined, undefined), { ok: true, value: null })
		assert.equal(validateEscalationArgs('workspace-write', undefined).ok, false)
		assert.equal(validateEscalationArgs(undefined, 'need write').ok, false)
		assert.equal(validateEscalationArgs('workspace-write', '   ').ok, false)
		assert.equal(validateEscalationArgs('read-only', 'narrow').ok, false)
		assert.deepEqual(validateEscalationArgs('danger-full-access', '  install pkg  '), {
			ok: true,
			value: { requestedMode: 'danger-full-access', justification: 'install pkg' },
		})
	})

	it('checks strictly wider transitions and extends/strips schema fields cleanly', () => {
		assert.equal(isStrictlyWider('read-only', 'workspace-write'), true)
		assert.equal(isStrictlyWider('read-only', 'danger-full-access'), true)
		assert.equal(isStrictlyWider('workspace-write', 'danger-full-access'), true)
		assert.equal(isStrictlyWider('workspace-write', 'workspace-write'), false)
		assert.equal(isStrictlyWider('danger-full-access', 'workspace-write'), false)

		const extended = extendParametersWithEscalation({
			type: 'object',
			properties: { command: { type: 'string' } },
			required: ['command'],
		})
		const props = extended.properties as Record<string, unknown>
		assert.ok('command' in props)
		assert.ok('sandbox_permissions' in props)
		assert.ok('justification' in props)
		assert.deepEqual(extended.required, ['command'])

		assert.deepEqual(
			stripEscalationArgs({
				command: 'ls',
				sandbox_permissions: 'workspace-write',
				justification: 'reason',
			}),
			{ command: 'ls' },
		)
	})
})

describe('bwrap sandbox helpers', () => {
	it('forces bwrap on sudo mode even when XIAOLI_SANDBOX_BACKEND=disabled', () => {
		assert.equal(resolveSandboxBackend({ XIAOLI_SANDBOX_BACKEND: 'disabled', XIAOLI_WORKER_MODE: 'sudo' }, 'linux'), 'bwrap')
		assert.equal(resolveSandboxBackend({ XIAOLI_SANDBOX_BACKEND: 'disabled', XIAOLI_WORKER_MODE: 'direct' }, 'linux'), 'disabled')
		assert.equal(resolveSandboxBackend({ XIAOLI_SANDBOX_BACKEND: 'bwrap' }, 'win32'), 'bwrap')
		assert.equal(resolveSandboxBackend({}, 'linux'), 'bwrap')
		assert.equal(resolveSandboxBackend({}, 'win32'), 'disabled')
	})

	it('builds bwrap argv with read-only / workspace-write binds and masked dirs', () => {
		const base = makeTempDir('xiaoli-bwrap-')
		const ws = join(base, 'workspaces', 'ws-1')
		const agentDir = join(base, 'agent')
		const sessionsDir = join(base, 'sessions')
		mkdirSync(ws, { recursive: true })
		mkdirSync(agentDir, { recursive: true })
		mkdirSync(sessionsDir, { recursive: true })

		try {
			const realWs = resolveCanonicalPath(ws)
			const realAgent = resolveCanonicalPath(agentDir)
			const realSessions = resolveCanonicalPath(sessionsDir)

			const roArgv = buildBwrapArgv({
				mode: 'read-only',
				cwd: ws,
				command: 'ls -la',
				maskedDirs: [agentDir, sessionsDir, base],
			})
			assert.ok(!roArgv.includes('--bind'))
			assert.ok(roArgv.includes(realAgent))
			assert.ok(roArgv.includes(realSessions))
			// 父目录 base 包含 cwd，不能被 tmpfs 遮蔽
			assert.ok(!roArgv.includes(resolveCanonicalPath(base)))
			assert.deepEqual(roArgv.slice(-3), ['/bin/bash', '-c', 'ls -la'])

			const wwArgv = buildBwrapArgv({
				mode: 'workspace-write',
				cwd: ws,
				command: 'echo hi > a.txt',
				maskedDirs: [agentDir, sessionsDir],
			})
			const bindIdx = wwArgv.indexOf('--bind')
			assert.ok(bindIdx >= 0)
			assert.equal(wwArgv[bindIdx + 1], realWs)
			assert.equal(wwArgv[bindIdx + 2], realWs)
		} finally {
			rmSync(base, { recursive: true, force: true })
		}
	})

	it('detects sandbox denials and formats policy-aware hints', () => {
		assert.equal(isLikelySandboxDenial('Read-only file system', 1), true)
		assert.equal(isLikelySandboxDenial('Permission denied', 126), true)
		assert.equal(isLikelySandboxDenial('Read-only file system', 0), false)
		assert.equal(isLikelySandboxDenial('syntax error', 1), false)

		assert.match(formatSandboxDenialHint('read-only', 'ask'), /workspace-write/)
		assert.match(formatSandboxDenialHint('workspace-write', 'ask'), /danger-full-access/)
		assert.match(formatSandboxDenialHint('read-only', 'never'), /do not request sandbox_permissions/)
	})

	it('fails closed with SandboxUnavailableError when bwrap probe fails', async () => {
		const ops = createBwrapBashOperations({
			mode: 'workspace-write',
			cwd: tmpdir(),
			maskedDirs: [],
			probe: async () => ({ ok: false, detail: 'bwrap not found' }),
		})
		await assert.rejects(
			() => ops.exec('echo hi', tmpdir(), { onData: () => undefined }),
			(err: unknown) => {
				assert.ok(err instanceof SandboxUnavailableError)
				assert.equal(err.code, SANDBOX_UNAVAILABLE)
				return true
			},
		)
	})
})

describe('one-shot escalation end-to-end with sandboxed tools', () => {
	it('bwrap mode runs bash directly without prompting, escalates once on approval, and resets next call', async () => {
		const ws = makeTempDir('xiaoli-esc-')
		const events: Array<{ kind: string; payload: unknown }> = []
		const calls: string[] = []

		const perm = new PermissionRuntime({
			cwd: ws,
			sandboxBackend: 'bwrap',
			initialConfig: { preset: 'read-only', sandbox_mode: 'read-only', approval_policy: 'ask' },
			emitEvent: (kind, payload) => events.push({ kind, payload }),
		})

		const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => Promise<unknown> | unknown>>()
		const fakeApi = {
			on: (name: string, fn: (event: unknown, ctx: unknown) => Promise<unknown> | unknown) => {
				const list = handlers.get(name) ?? []
				list.push(fn)
				handlers.set(name, list)
				return () => undefined
			},
			getAllTools: () => [],
		} as unknown as ExtensionAPI
		createPermissionExtension(perm, ws)(fakeApi)

		const emitToolCall = async (
			event: Partial<ToolCallEvent> & { toolName: string; toolCallId: string; input: Record<string, unknown> },
		): Promise<ToolCallEventResult | undefined> => {
			for (const h of handlers.get('tool_call') ?? []) {
				const res = (await h({ type: 'tool_call', ...event }, {})) as ToolCallEventResult | undefined
				if (res !== undefined) return res
			}
			return undefined
		}

		const makeOps = (label: string, exitCode = 0, out = 'ok'): BashOperations => ({
			exec: async (_cmd, _cwd, opts) => {
				calls.push(label)
				opts.onData(Buffer.from(out))
				return { exitCode }
			},
		})

		const [bashTool] = createSandboxedTools({
			cwd: ws,
			maskedDirs: [],
			permissionRuntime: perm,
			localBashOps: makeOps('local'),
			bwrapOpsFactory: (mode) => makeOps(`bwrap:${mode}`, mode === 'read-only' ? 1 : 0, mode === 'read-only' ? 'Read-only file system' : 'ok'),
		})

		const fakeCtx = {
			sessionManager: {
				getSessionId: () => 's-test',
				getSessionFile: () => undefined,
			},
			model: undefined,
		} as unknown as ExtensionToolContext

		try {
			assert.match(renderPermissionPolicyPrompt(perm.getConfig(), ws, 'bwrap'), /bwrap/)

			// 1. bwrap 后端下未传提权参数的 bash 不弹窗，直接进只读沙箱，失败附带 [sandbox-denied] 提示
			assert.equal(await emitToolCall({ toolName: 'bash', toolCallId: 'c1', input: { command: 'touch a' } }), undefined)
			assert.equal(events.length, 0)
			const r1 = await bashTool!.execute('c1', { command: 'touch a' }, undefined, undefined, fakeCtx)
			const r1Text = r1.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n')
			assert.match(r1Text, /\[sandbox-denied\]/)
			assert.deepEqual(calls, ['bwrap:read-only'])

			// 2. 携带非配对提权参数直接拦下
			const bad = await emitToolCall({
				toolName: 'bash',
				toolCallId: 'c2',
				input: { command: 'touch a', sandbox_permissions: 'workspace-write' },
			})
			assert.equal(bad?.block, true)
			assert.match(bad?.reason ?? '', /sandbox-escalation-invalid/)

			// 3. 携带成对提权参数并获批后，仅当次走 bwrap:workspace-write
			const askPromise = emitToolCall({
				toolName: 'bash',
				toolCallId: 'c3',
				input: { command: 'touch a', sandbox_permissions: 'workspace-write', justification: 'create file' },
			})
			const req = events[0]?.payload as PendingApprovalPayload
			assert.equal(req.target_mode, 'workspace-write')
			perm.resolveApproval(req.approval_id, 'allowed-once')
			assert.equal(await askPromise, undefined)

			await bashTool!.execute(
				'c3',
				{ command: 'touch a', sandbox_permissions: 'workspace-write', justification: 'create file' },
				undefined,
				undefined,
				fakeCtx,
			)
			assert.equal(perm.getCallMode('c3'), undefined)

			// 4. 下一轮未申请提权自动恢复只读沙箱
			await bashTool!.execute('c4', { command: 'touch b' }, undefined, undefined, fakeCtx)
			assert.deepEqual(calls, ['bwrap:read-only', 'bwrap:workspace-write', 'bwrap:read-only'])
		} finally {
			rmSync(ws, { recursive: true, force: true })
		}
	})
})
