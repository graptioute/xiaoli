// 历史对话读取、JSONL 解析归并、分页与路径安全测试
import { SessionManager as PiSessionManager } from '@earendil-works/pi-coding-agent'
import Fastify from 'fastify'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import type { AgentConfig } from '../src/config.ts'
import { PathError } from '../src/paths.ts'
import { registerSessionRoutes } from '../src/routes/sessions.routes.ts'
import type { RouteContext } from '../src/routes/types.ts'
import { formatPromptWithAttachments } from '../src/session/attachments.ts'
import { parseHistoryMessages } from '../src/session/history/parser.ts'
import { readSessionMessages } from '../src/session/history/reader.ts'
import type { SessionManager } from '../src/session/manager.ts'
import { LENGTH_TRUNCATED_ERROR_MESSAGE } from '../src/session/shared.ts'

function jsonl(...lines: unknown[]): string {
	return lines.map((line) => JSON.stringify(line)).join('\n') + '\n'
}

describe('parseHistoryMessages', () => {
	it('merges thinking, multiple tool calls, tool results, and text in one assistant turn', () => {
		const content = jsonl(
			{ type: 'session', version: 3, id: 'pi-1', timestamp: '2026-01-01T00:00:00.000Z', cwd: '/w' },
			{
				type: 'message',
				id: 'sys1',
				parentId: null,
				timestamp: '2026-01-01T00:00:00.100Z',
				message: { role: 'system', content: 'system prompt', timestamp: 1 },
			},
			{
				type: 'message',
				id: 'u1',
				parentId: 'sys1',
				timestamp: '2026-01-01T00:00:01.000Z',
				message: { role: 'user', content: '查看 package.json', timestamp: 2 },
			},
			{
				type: 'message',
				id: 'a1',
				parentId: 'u1',
				timestamp: '2026-01-01T00:00:02.000Z',
				message: {
					role: 'assistant',
					content: [
						{ type: 'thinking', thinking: '先读文件' },
						{ type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'package.json' } },
					],
					stopReason: 'toolUse',
					timestamp: 3,
				},
			},
			{
				type: 'message',
				id: 'tr1',
				parentId: 'a1',
				timestamp: '2026-01-01T00:00:03.000Z',
				message: {
					role: 'toolResult',
					toolCallId: 'call-1',
					toolName: 'read',
					content: [{ type: 'text', text: '{"name":"xiaoli"}' }],
					isError: false,
					timestamp: 4,
				},
			},
			{
				type: 'message',
				id: 'a2',
				parentId: 'tr1',
				timestamp: '2026-01-01T00:00:04.000Z',
				message: {
					role: 'assistant',
					content: [
						{ type: 'toolCall', id: 'call-2', name: 'bash', arguments: { command: 'false' } },
					],
					stopReason: 'toolUse',
					timestamp: 5,
				},
			},
			{
				type: 'message',
				id: 'tr2',
				parentId: 'a2',
				timestamp: '2026-01-01T00:00:05.000Z',
				message: {
					role: 'toolResult',
					toolCallId: 'call-2',
					toolName: 'bash',
					content: [{ type: 'text', text: 'exit 1' }],
					isError: true,
					timestamp: 6,
				},
			},
			{
				type: 'message',
				id: 'a3',
				parentId: 'tr2',
				timestamp: '2026-01-01T00:00:06.000Z',
				message: {
					role: 'assistant',
					content: [{ type: 'text', text: '读取成功，命令执行失败。' }],
					stopReason: 'stop',
					timestamp: 7,
				},
			},
		)

		const res = parseHistoryMessages(content)
		assert.equal(res.has_more, false)
		assert.equal(res.next_before, null)
		assert.equal(res.messages.length, 2)

		assert.deepEqual(res.messages[0], {
			id: 'u1',
			role: 'user',
			createdAt: '2026-01-01T00:00:01.000Z',
			text: '查看 package.json',
		})

		const assistant = res.messages[1]
		assert.ok(assistant)
		assert.equal(assistant.id, 'a1')
		assert.equal(assistant.role, 'assistant')
		assert.deepEqual(assistant.parts, [
			{ type: 'thinking', text: '先读文件' },
			{
				type: 'tool',
				callId: 'call-1',
				name: 'read',
				args: '{"path":"package.json"}',
				status: 'done',
				durationMs: null,
				result: '{"name":"xiaoli"}',
			},
			{
				type: 'tool',
				callId: 'call-2',
				name: 'bash',
				args: '{"command":"false"}',
				status: 'error',
				durationMs: null,
				result: 'exit 1',
			},
			{ type: 'text', text: '读取成功，命令执行失败。' },
		])
	})

	it('handles unmatched tool calls based on isLiveRunning and records aborted/error stop reasons', () => {
		const content = jsonl(
			{ type: 'session', version: 3, id: 'pi-2', timestamp: '2026-01-01T00:00:00.000Z', cwd: '/w' },
			{
				type: 'message',
				id: 'u1',
				parentId: null,
				timestamp: '2026-01-01T00:00:01.000Z',
				message: { role: 'user', content: [{ type: 'text', text: 'run' }], timestamp: 1 },
			},
			{
				type: 'message',
				id: 'a1',
				parentId: 'u1',
				timestamp: '2026-01-01T00:00:02.000Z',
				message: {
					role: 'assistant',
					content: [
						{ type: 'toolCall', id: 'call-open', name: 'bash', arguments: { command: 'sleep 10' } },
					],
					stopReason: 'aborted',
					timestamp: 2,
				},
			},
			{
				type: 'message',
				id: 'u2',
				parentId: 'a1',
				timestamp: '2026-01-01T00:00:03.000Z',
				message: { role: 'user', content: 'retry', timestamp: 3 },
			},
			{
				type: 'message',
				id: 'a2',
				parentId: 'u2',
				timestamp: '2026-01-01T00:00:04.000Z',
				message: {
					role: 'assistant',
					content: [{ type: 'toolCall', id: 'call-live', name: 'read', arguments: { path: 'a' } }],
					stopReason: 'error',
					errorMessage: 'upstream timeout',
					timestamp: 4,
				},
			},
		)

		const idleView = parseHistoryMessages(content, { isLiveRunning: false })
		assert.equal(idleView.messages.length, 4)
		assert.equal(idleView.messages[1]?.aborted, true)
		assert.equal(
			idleView.messages[1]?.parts?.[0]?.type === 'tool' && idleView.messages[1].parts[0].status,
			'error',
		)
		assert.equal(
			idleView.messages[3]?.parts?.[0]?.type === 'tool' && idleView.messages[3].parts[0].status,
			'error',
		)
		assert.deepEqual(idleView.messages[3]?.parts?.[1], { type: 'error', message: 'upstream timeout' })

		const liveView = parseHistoryMessages(content, { isLiveRunning: true })
		// Previous closed turn still marks unfinished tool as error; only trailing live turn keeps running
		assert.equal(
			liveView.messages[1]?.parts?.[0]?.type === 'tool' && liveView.messages[1].parts[0].status,
			'error',
		)
		assert.equal(
			liveView.messages[3]?.parts?.[0]?.type === 'tool' && liveView.messages[3].parts[0].status,
			'running',
		)
	})

	it('follows active leaf branch, keeps pre-compaction history, skips metadata entries, and truncates long values', () => {
		const longOutput = 'x'.repeat(3000)
		const content = jsonl(
			{ type: 'session', version: 3, id: 'pi-3', timestamp: '2026-01-01T00:00:00.000Z', cwd: '/w' },
			{
				type: 'message',
				id: 'u1',
				parentId: null,
				timestamp: '2026-01-01T00:00:01.000Z',
				message: { role: 'user', content: 'first', timestamp: 1 },
			},
			{
				type: 'message',
				id: 'a1',
				parentId: 'u1',
				timestamp: '2026-01-01T00:00:02.000Z',
				message: { role: 'assistant', content: [{ type: 'text', text: 'first reply' }], timestamp: 2 },
			},
			// Abandoned sibling branch from u1
			{
				type: 'message',
				id: 'a-abandoned',
				parentId: 'u1',
				timestamp: '2026-01-01T00:00:02.500Z',
				message: { role: 'assistant', content: [{ type: 'text', text: 'abandoned' }], timestamp: 2 },
			},
			{
				type: 'model_change',
				id: 'mc1',
				parentId: 'a1',
				timestamp: '2026-01-01T00:00:03.000Z',
				provider: 'deepseek',
				modelId: 'deepseek-chat',
			},
			{
				type: 'compaction',
				id: 'cmp1',
				parentId: 'mc1',
				timestamp: '2026-01-01T00:00:04.000Z',
				summary: 'summary',
				firstKeptEntryId: 'a1',
				tokensBefore: 1000,
			},
			{
				type: 'usage',
				id: 'usg1',
				parentId: 'cmp1',
				timestamp: '2026-01-01T00:00:04.500Z',
				kind: 'turn',
				provider: 'deepseek',
				model: 'deepseek-chat',
				usage: {
					input: 1,
					output: 1,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 2,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
			},
			{
				type: 'custom',
				id: 'cus1',
				parentId: 'usg1',
				timestamp: '2026-01-01T00:00:05.000Z',
				customType: 'ext',
				data: {},
			},
			{
				type: 'label',
				id: 'lbl1',
				parentId: 'cus1',
				timestamp: '2026-01-01T00:00:05.200Z',
				targetId: 'u1',
				label: 'pin',
			},
			{
				type: 'session_info',
				id: 'si1',
				parentId: 'lbl1',
				timestamp: '2026-01-01T00:00:05.400Z',
				name: 'My Session',
			},
			{
				type: 'message',
				id: 'u2',
				parentId: 'si1',
				timestamp: '2026-01-01T00:00:06.000Z',
				message: { role: 'user', content: 'second', timestamp: 6 },
			},
			{
				type: 'message',
				id: 'a2',
				parentId: 'u2',
				timestamp: '2026-01-01T00:00:07.000Z',
				message: {
					role: 'assistant',
					content: [{ type: 'toolCall', id: 'c-long', name: 'bash', arguments: { command: 'cat' } }],
					timestamp: 7,
				},
			},
			{
				type: 'message',
				id: 'tr-long',
				parentId: 'a2',
				timestamp: '2026-01-01T00:00:08.000Z',
				message: {
					role: 'toolResult',
					toolCallId: 'c-long',
					toolName: 'bash',
					content: [{ type: 'text', text: longOutput }],
					isError: false,
					timestamp: 8,
				},
			},
		)

		const res = parseHistoryMessages(content)
		assert.deepEqual(
			res.messages.map((m) => m.id),
			['u1', 'a1', 'u2', 'a2'],
		)
		const toolPart = res.messages[3]?.parts?.[0]
		assert.equal(toolPart?.type, 'tool')
		if (toolPart?.type === 'tool') {
			assert.equal(typeof toolPart.result, 'string')
			assert.equal((toolPart.result as string).length, 2049)
			assert.equal((toolPart.result as string).endsWith('…'), true)
		}
	})

	it('paginates with limit and before cursor cleanly', () => {
		const entries: unknown[] = [
			{ type: 'session', version: 3, id: 'pi-4', timestamp: '2026-01-01T00:00:00.000Z', cwd: '/w' },
		]
		let parentId: string | null = null
		for (let i = 1; i <= 5; i++) {
			const id = `m${i}`
			entries.push({
				type: 'message',
				id,
				parentId,
				timestamp: `2026-01-01T00:00:0${i}.000Z`,
				message: {
					role: i % 2 === 1 ? 'user' : 'assistant',
					content: i % 2 === 1 ? `q${i}` : [{ type: 'text', text: `a${i}` }],
					timestamp: i
				},
			})
			parentId = id
		}
		const content = jsonl(...entries)

		const page1 = parseHistoryMessages(content, { limit: 2 })
		assert.deepEqual(page1.messages.map((m) => m.id), ['m4', 'm5'])
		assert.equal(page1.has_more, true)
		assert.equal(page1.next_before, 'm4')

		const page2 = parseHistoryMessages(content, { limit: 2, before: page1.next_before! })
		assert.deepEqual(page2.messages.map((m) => m.id), ['m2', 'm3'])
		assert.equal(page2.has_more, true)
		assert.equal(page2.next_before, 'm2')

		const page3 = parseHistoryMessages(content, { limit: 2, before: page2.next_before! })
		assert.deepEqual(page3.messages.map((m) => m.id), ['m1'])
		assert.equal(page3.has_more, false)
		assert.equal(page3.next_before, null)

		const unknown = parseHistoryMessages(content, { limit: 2, before: 'does-not-exist' })
		assert.deepEqual(unknown, { messages: [], has_more: false, next_before: null })
	})

	it('appends truncation error for length stopReason without toolCall, and omits it when toolCall recovers', () => {
		const content = jsonl(
			{ type: 'session', version: 3, id: 'pi-len', timestamp: '2026-01-01T00:00:00.000Z', cwd: '/w' },
			{
				type: 'message',
				id: 'u1',
				parentId: null,
				timestamp: '2026-01-01T00:00:01.000Z',
				message: { role: 'user', content: 'write game', timestamp: 1 },
			},
			{
				type: 'message',
				id: 'a1',
				parentId: 'u1',
				timestamp: '2026-01-01T00:00:02.000Z',
				message: {
					role: 'assistant',
					content: [{ type: 'thinking', thinking: 'thinking too long...' }],
					stopReason: 'length',
					timestamp: 2,
				},
			},
			{
				type: 'message',
				id: 'u2',
				parentId: 'a1',
				timestamp: '2026-01-01T00:00:03.000Z',
				message: { role: 'user', content: 'try again', timestamp: 3 },
			},
			{
				type: 'message',
				id: 'a2',
				parentId: 'u2',
				timestamp: '2026-01-01T00:00:04.000Z',
				message: {
					role: 'assistant',
					content: [{ type: 'toolCall', id: 'call-trunc', name: 'write', arguments: { path: 'a.py' } }],
					stopReason: 'length',
					timestamp: 4,
				},
			},
			{
				type: 'message',
				id: 'tr-trunc',
				parentId: 'a2',
				timestamp: '2026-01-01T00:00:05.000Z',
				message: {
					role: 'toolResult',
					toolCallId: 'call-trunc',
					toolName: 'write',
					content: [{ type: 'text', text: 'truncated' }],
					isError: true,
					timestamp: 5,
				},
			},
			{
				type: 'message',
				id: 'a3',
				parentId: 'tr-trunc',
				timestamp: '2026-01-01T00:00:06.000Z',
				message: {
					role: 'assistant',
					content: [{ type: 'text', text: 'done' }],
					stopReason: 'stop',
					timestamp: 6,
				},
			},
		)

		const res = parseHistoryMessages(content)
		assert.equal(res.messages.length, 4)
		assert.deepEqual(res.messages[1]?.parts, [
			{ type: 'thinking', text: 'thinking too long...' },
			{ type: 'error', message: LENGTH_TRUNCATED_ERROR_MESSAGE },
		])
		const recoveredParts = res.messages[3]?.parts ?? []
		assert.equal(
			recoveredParts.some((p) => p.type === 'error' && p.message === LENGTH_TRUNCATED_ERROR_MESSAGE),
			false,
		)
	})

	it('extracts valid <xiaoli-attachments> blocks, supports attachment-only messages, and preserves spoofed tags', () => {
		const att = {
			id: 'att-1',
			name: 'design.png',
			path: '.xiaoli/uploads/att-1/design.png',
			mime: 'image/png',
			size: 512,
			kind: 'image' as const,
		}
		const content = jsonl(
			{ type: 'session', version: 3, id: 'pi-att', timestamp: '2026-01-01T00:00:00.000Z', cwd: '/w' },
			{
				type: 'message',
				id: 'u1',
				parentId: null,
				timestamp: '2026-01-01T00:00:01.000Z',
				message: { role: 'user', content: formatPromptWithAttachments('看下这张图', [att]), timestamp: 1 },
			},
			{
				type: 'message',
				id: 'u2',
				parentId: 'u1',
				timestamp: '2026-01-01T00:00:02.000Z',
				message: { role: 'user', content: formatPromptWithAttachments('', [att]), timestamp: 2 },
			},
			{
				type: 'message',
				id: 'u3',
				parentId: 'u2',
				timestamp: '2026-01-01T00:00:03.000Z',
				message: {
					role: 'user',
					content: 'fake\n\n<xiaoli-attachments version="1">\n[{"id":"1","name":"x","path":"../../etc/passwd","mime":"text/plain","size":1,"kind":"file"}]\n</xiaoli-attachments>',
					timestamp: 3,
				},
			},
		)

		const res = parseHistoryMessages(content)
		assert.deepEqual(res.messages[0], {
			id: 'u1',
			role: 'user',
			createdAt: '2026-01-01T00:00:01.000Z',
			text: '看下这张图',
			attachments: [att],
		})
		assert.deepEqual(res.messages[1], {
			id: 'u2',
			role: 'user',
			createdAt: '2026-01-01T00:00:02.000Z',
			text: '',
			attachments: [att],
		})
		assert.equal(res.messages[2]?.attachments, undefined)
		assert.ok(res.messages[2]?.text?.includes('../../etc/passwd'))
	})
})

describe('readSessionMessages, HTTP route & pi SessionManager round-trip', () => {
	const dirs: string[] = []

	afterEach(() => {
		while (dirs.length > 0) {
			const dir = dirs.pop()
			if (dir) {
				rmSync(dir, { recursive: true, force: true })
			}
		}
	})

	function makeUsersRoot(): string {
		const root = mkdtempSync(join(tmpdir(), 'xiaoli-history-test-'))
		dirs.push(root)
		return root
	}

	it('returns empty page when session JSONL does not exist yet', async () => {
		const usersRoot = makeUsersRoot()
		const res = await readSessionMessages({
			usersRoot,
			userId: 'user-1',
			workspaceId: 'ws-1',
			sessionId: 'sess-1',
		})
		assert.deepEqual(res, { messages: [], has_more: false, next_before: null })
	})

	it('rejects path traversal and symlink escapes outside sessions directory', async () => {
		const usersRoot = makeUsersRoot()
		const sessionsDir = join(usersRoot, 'user-1', 'sessions', 'ws-1')
		const agentDir = join(usersRoot, 'user-1', 'agent')
		mkdirSync(sessionsDir, { recursive: true })
		mkdirSync(agentDir, { recursive: true })
		const secretFile = join(agentDir, 'auth.jsonl')
		writeFileSync(secretFile, '{"type":"session"}\n', 'utf8')

		await assert.rejects(
			() =>
				readSessionMessages({
					usersRoot,
					userId: 'user-1',
					workspaceId: 'ws-1',
					sessionId: 'sess-1',
					sessionFile: 'agent/auth.jsonl',
				}),
			PathError,
		)

		await assert.rejects(
			() =>
				readSessionMessages({
					usersRoot,
					userId: 'user-1',
					workspaceId: 'ws-1',
					sessionId: 'sess-1',
					sessionFile: '../user-2/sessions/ws-1/s.jsonl',
				}),
			PathError,
		)

		const symlinkTarget = join(sessionsDir, 'escape.jsonl')
		symlinkSync(secretFile, symlinkTarget)
		await assert.rejects(
			() =>
				readSessionMessages({
					usersRoot,
					userId: 'user-1',
					workspaceId: 'ws-1',
					sessionId: 'sess-1',
					sessionFile: 'sessions/ws-1/escape.jsonl',
				}),
			PathError,
		)
	})

	it('persists and reopens a deterministic session file with pi SessionManager and reads it via HTTP route', async () => {
		const usersRoot = makeUsersRoot()
		const cwd = join(usersRoot, 'user-1', 'workspaces', 'ws-1')
		const sessionDir = join(usersRoot, 'user-1', 'sessions', 'ws-1')
		const sessionFile = join(sessionDir, 'sess-1.jsonl')
		mkdirSync(cwd, { recursive: true })
		mkdirSync(sessionDir, { recursive: true })

		const sm1 = PiSessionManager.open(sessionFile, sessionDir, cwd)
		const piSessionId = sm1.getSessionId()
		sm1.appendMessage({ role: 'user', content: '你好小荔', timestamp: Date.now() })
		sm1.appendMessage({
			role: 'assistant',
			content: [{ type: 'text', text: '你好，有什么可以帮您？' }],
			api: 'openai-completions',
			provider: 'deepseek',
			model: 'deepseek-chat',
			usage: {
				input: 10,
				output: 12,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 22,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: 'stop',
			timestamp: Date.now(),
		})

		// Reopen same file as if worker restarted after idle reap
		const sm2 = PiSessionManager.open(sessionFile, sessionDir, cwd)
		assert.equal(sm2.getSessionId(), piSessionId)
		assert.equal(sm2.getSessionFile(), sessionFile)
		assert.equal(sm2.buildSessionContext().messages.length, 2)

		const app = Fastify({ logger: false })
		app.setErrorHandler(async (error: Error, _req, reply) => {
			if (error instanceof PathError) {
				await reply.code(400).send({ error: error.message })
				return
			}
			await reply.code(500).send({ error: error.message })
		})

		const config: AgentConfig = {
			listen: '127.0.0.1:0',
			maxUploadBytes: 20 * 1024 * 1024,
			advertise: 'http://127.0.0.1:7000',
			usersRoot,
			sharedRoot: usersRoot,
			joinToken: '',
			maxSessions: 5,
			defaultModel: { provider: 'deepseek', model: 'deepseek-chat', api: null, baseUrl: null, apiKey: null, maxTokens: null },
		}
		const ctx: RouteContext = {
			config,
			manager: { get: () => undefined } as unknown as SessionManager,
			log: app.log,
		}
		await registerSessionRoutes(app, ctx)

		const res = await app.inject({
			method: 'GET',
			url: '/sessions/sess-1/messages?user_id=user-1&workspace_id=ws-1&limit=10',
		})
		assert.equal(res.statusCode, 200)
		const body = res.json() as {
			messages: Array<{ role: string; text?: string; parts?: Array<{ type: string; text?: string }> }>;
			has_more: boolean;
			next_before: string | null;
		}
		assert.equal(body.has_more, false)
		assert.equal(body.next_before, null)
		assert.equal(body.messages.length, 2)
		assert.equal(body.messages[0]?.text, '你好小荔')
		assert.deepEqual(body.messages[1]?.parts, [{ type: 'text', text: '你好，有什么可以帮您？' }])
		assert.equal((body.messages[1] as { provider?: string }).provider, 'deepseek')
		assert.equal((body.messages[1] as { model?: string }).model, 'deepseek-chat')

		const badLimit = await app.inject({
			method: 'GET',
			url: '/sessions/sess-1/messages?user_id=user-1&workspace_id=ws-1&limit=0',
		})
		assert.equal(badLimit.statusCode, 400)

		await app.close()
	})
})
