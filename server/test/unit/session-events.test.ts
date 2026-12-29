import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox'
import Fastify from 'fastify'
import type { ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionService } from '../../src/domain/sessions.service.ts'
import type { RouteContext } from '../../src/http/context.ts'
import { registerErrorHandlers } from '../../src/http/errors.ts'
import { registerSessionRoutes } from '../../src/http/routes/sessions.routes.ts'
import type { SessionRow } from '../../src/store/schema.ts'
import type { WorkerManager } from '../../src/worker/manager.ts'
import { SessionEventRing } from '../../src/worker/sse/ring.ts'
import { SseHub } from '../../src/worker/sse/sse-hub.ts'

type ParsedSseEvent = {
	id?: string
	event: string
	data: Record<string, unknown>
}

function parseSseBody(raw: string): ParsedSseEvent[] {
	return raw
		.split('\n\n')
		.map((block) => block.trim())
		.filter(Boolean)
		.map((block) => {
			let id: string | undefined
			let event = 'message'
			const dataLines: string[] = []
			for (const line of block.split('\n')) {
				if (line.startsWith('id: ')) {
					id = line.slice(4)
				} else if (line.startsWith('event: ')) {
					event = line.slice(7)
				} else if (line.startsWith('data: ')) {
					dataLines.push(line.slice(6))
				}
			}
			return {
				...(id !== undefined ? { id } : {}),
				event,
				data: JSON.parse(dataLines.join('\n')) as Record<string, unknown>
			}
		})
}

function makeSessionRow(overrides?: Partial<SessionRow>): SessionRow {
	const now = new Date('2026-01-01T00:00:00.000Z')
	return {
		id: 'sess-1',
		user_id: 'user-1',
		workspace_id: 'ws-1',
		title: '测试会话',
		pi_session_id: null,
		session_file: null,
		status: 'running',
		model_id: 'model-1',
		model: 'deepseek-chat',
		thinking: 'medium',
		permission_preset: 'workspace-write',
		sandbox_mode: 'workspace-write',
		approval_policy: 'ask',
		last_run_at: null,
		last_error: null,
		created_at: now,
		updated_at: now,
		pinned_at: null,
		archived_at: null,
		...overrides
	}
}

function makeFakeResponse() {
	const chunks: string[] = []
	let ended = false
	const res = {
		writableEnded: false,
		destroyed: false,
		write: (chunk: string) => {
			chunks.push(chunk)
			return true
		},
		end: () => {
			ended = true
			res.writableEnded = true
		}
	}
	return {
		res: res as unknown as ServerResponse,
		chunks,
		isEnded: () => ended
	}
}

function makeTestApp(options: {
	authUserId?: string | null
	ring?: SessionEventRing
	session?: SessionRow
	onUserSubscribed?: (userId: string, sse: SseHub) => void
}) {
	const app = Fastify({ logger: false }).withTypeProvider<TypeBoxTypeProvider>()
	registerErrorHandlers(app)
	app.decorateRequest('auth', null)
	app.addHook('onRequest', async (request) => {
		const uid = options.authUserId === undefined ? 'user-1' : options.authUserId
		if (uid) {
			request.auth = {
				userId: uid,
				username: uid,
				displayName: uid,
				role: 'member',
				mustChangePassword: false
			}
		}
	})

	const ring = options.ring ?? new SessionEventRing()
	const sse = new SseHub()
	const originalSubscribe = sse.subscribe.bind(sse)
	const originalSubscribeUser = sse.subscribeUser.bind(sse)

	vi.spyOn(sse, 'subscribe').mockImplementation((sessionId, res) => {
		const unsub = originalSubscribe(sessionId, res)
		setImmediate(() => {
			if (!res.writableEnded && !res.destroyed) {
				res.end()
			}
		})
		return unsub
	})

	vi.spyOn(sse, 'subscribeUser').mockImplementation((userId, res) => {
		const unsub = originalSubscribeUser(userId, res)
		setImmediate(() => {
			options.onUserSubscribed?.(userId, sse)
			if (!res.writableEnded && !res.destroyed) {
				res.end()
			}
		})
		return unsub
	})

	const registerSessionOwner = vi.fn()
	const session = options.session ?? makeSessionRow()
	const context = {
		sessionsService: {
			getOwned: vi.fn().mockResolvedValue(session)
		} as unknown as SessionService,
		workerManager: {
			sse,
			getRing: () => ring,
			registerSessionOwner,
			getPendingApprovals: () => []
		} as unknown as WorkerManager
	} as unknown as RouteContext

	return { app, context, sse, registerSessionOwner, ring }
}

afterEach(() => {
	vi.restoreAllMocks()
})

describe('SSE resume & user-level events', () => {
	it('returns snapshot with resumed: false on fresh connect', async () => {
		const ring = new SessionEventRing()
		ring.push({
			type: 'event',
			session_id: 'sess-1',
			epoch: 'e1',
			seq: 1,
			kind: 'assistant_delta',
			payload: { text: 'a' }
		})

		const { app, context, sse, registerSessionOwner } = makeTestApp({ ring })
		await registerSessionRoutes(app, context)

		const res = await app.inject({
			method: 'GET',
			url: '/api/sessions/sess-1/events'
		})

		expect(res.statusCode).toBe(200)
		expect(registerSessionOwner).toHaveBeenCalledWith('sess-1', 'user-1')
		const events = parseSseBody(res.payload)
		expect(events).toHaveLength(1)
		expect(events[0]).toEqual({
			event: 'snapshot',
			data: {
				sessionId: 'sess-1',
				status: 'running',
				modelId: 'model-1',
				model: 'deepseek-chat',
				thinking: 'medium',
				permission: {
					preset: 'workspace-write',
					sandboxMode: 'workspace-write',
					approvalPolicy: 'ask',
					effectivePreset: 'workspace-write'
				},
				pendingApprovals: [],
				epoch: 'e1',
				latestSeq: 1,
				resumed: false
			}
		})

		sse.close()
		await app.close()
	})

	it('replays missed events with epoch and sends snapshot with resumed: true', async () => {
		const ring = new SessionEventRing()
		for (const seq of [1, 2, 3]) {
			ring.push({
				type: 'event',
				session_id: 'sess-1',
				epoch: 'e1',
				seq,
				kind: 'assistant_delta',
				payload: { text: `chunk-${seq}` }
			})
		}

		const { app, context, sse } = makeTestApp({ ring })
		await registerSessionRoutes(app, context)

		const res = await app.inject({
			method: 'GET',
			url: '/api/sessions/sess-1/events?after_seq=1&epoch=e1'
		})

		expect(res.statusCode).toBe(200)
		const events = parseSseBody(res.payload)
		expect(events.map((e) => e.event)).toEqual(['assistant_delta', 'assistant_delta', 'snapshot'])
		expect(events[0]).toEqual({
			id: '2',
			event: 'assistant_delta',
			data: {
				sessionId: 'sess-1',
				epoch: 'e1',
				seq: 2,
				kind: 'assistant_delta',
				payload: { text: 'chunk-2' }
			}
		})
		expect(events[1]).toEqual({
			id: '3',
			event: 'assistant_delta',
			data: {
				sessionId: 'sess-1',
				epoch: 'e1',
				seq: 3,
				kind: 'assistant_delta',
				payload: { text: 'chunk-3' }
			}
		})
		expect(events[2]?.data).toMatchObject({
			sessionId: 'sess-1',
			epoch: 'e1',
			latestSeq: 3,
			resumed: true
		})

		sse.close()
		await app.close()
	})

	it('prefers Last-Event-ID header over after_seq query param', async () => {
		const ring = new SessionEventRing()
		for (const seq of [1, 2, 3]) {
			ring.push({
				type: 'event',
				session_id: 'sess-1',
				epoch: 'e1',
				seq,
				kind: 'assistant_delta',
				payload: { text: `chunk-${seq}` }
			})
		}

		const { app, context, sse } = makeTestApp({ ring })
		await registerSessionRoutes(app, context)

		const res = await app.inject({
			method: 'GET',
			url: '/api/sessions/sess-1/events?after_seq=0&epoch=e1',
			headers: { 'last-event-id': '2' }
		})

		expect(res.statusCode).toBe(200)
		const events = parseSseBody(res.payload)
		expect(events.map((e) => e.event)).toEqual(['assistant_delta', 'snapshot'])
		expect(events[0]?.id).toBe('3')
		expect(events[0]?.data).toMatchObject({ seq: 3, epoch: 'e1' })
		expect(events[1]?.data).toMatchObject({ latestSeq: 3, resumed: true })

		sse.close()
		await app.close()
	})

	it('skips replay and returns resumed: false on epoch mismatch', async () => {
		const ring = new SessionEventRing()
		ring.push({
			type: 'event',
			session_id: 'sess-1',
			epoch: 'e2',
			seq: 1,
			kind: 'assistant_delta',
			payload: { text: 'fresh' }
		})
		ring.push({
			type: 'event',
			session_id: 'sess-1',
			epoch: 'e2',
			seq: 2,
			kind: 'assistant_delta',
			payload: { text: 'fresh-2' }
		})

		const { app, context, sse } = makeTestApp({ ring })
		await registerSessionRoutes(app, context)

		const res = await app.inject({
			method: 'GET',
			url: '/api/sessions/sess-1/events?after_seq=1&epoch=old-epoch'
		})

		expect(res.statusCode).toBe(200)
		const events = parseSseBody(res.payload)
		expect(events).toHaveLength(1)
		expect(events[0]?.event).toBe('snapshot')
		expect(events[0]?.data).toMatchObject({
			epoch: 'e2',
			latestSeq: 2,
			resumed: false
		})

		sse.close()
		await app.close()
	})

	it('skips replay and returns resumed: false when ring overflows', async () => {
		const ring = new SessionEventRing(2)
		for (const seq of [1, 2, 3, 4]) {
			ring.push({
				type: 'event',
				session_id: 'sess-1',
				epoch: 'e1',
				seq,
				kind: 'assistant_delta',
				payload: { text: `chunk-${seq}` }
			})
		}

		const { app, context, sse } = makeTestApp({ ring })
		await registerSessionRoutes(app, context)

		const res = await app.inject({
			method: 'GET',
			url: '/api/sessions/sess-1/events?after_seq=1&epoch=e1'
		})

		expect(res.statusCode).toBe(200)
		const events = parseSseBody(res.payload)
		expect(events).toHaveLength(1)
		expect(events[0]?.event).toBe('snapshot')
		expect(events[0]?.data).toMatchObject({
			epoch: 'e1',
			latestSeq: 4,
			resumed: false
		})

		sse.close()
		await app.close()
	})

	it('rejects unauthenticated GET /api/events and scopes events to the connected user', async () => {
		const unauth = makeTestApp({ authUserId: null })
		await registerSessionRoutes(unauth.app, unauth.context)
		const unauthRes = await unauth.app.inject({ method: 'GET', url: '/api/events' })
		expect(unauthRes.statusCode).toBe(401)
		unauth.sse.close()
		await unauth.app.close()

		const auth = makeTestApp({
			authUserId: 'user-1',
			onUserSubscribed: (_userId, hub) => {
				hub.publishUser('user-2', 'session_status', {
					sessionId: 'sess-other',
					status: 'idle',
					kind: 'done'
				})
				hub.publishUser('user-1', 'session_status', {
					sessionId: 'sess-1',
					status: 'idle',
					kind: 'done',
					aborted: false,
					seq: 9,
					epoch: 'e1'
				})
				hub.publishUser('user-1', 'session_title', {
					sessionId: 'sess-1',
					title: '新标题',
					seq: 10,
					epoch: 'e1'
				})
			}
		})
		await registerSessionRoutes(auth.app, auth.context)
		const okRes = await auth.app.inject({ method: 'GET', url: '/api/events' })
		expect(okRes.statusCode).toBe(200)
		const events = parseSseBody(okRes.payload)
		expect(events.map((e) => e.event)).toEqual(['connected', 'session_status', 'session_title'])
		expect(events[1]?.data).toMatchObject({
			sessionId: 'sess-1',
			status: 'idle',
			kind: 'done',
			seq: 9,
			epoch: 'e1'
		})
		expect(events[2]?.data).toMatchObject({
			sessionId: 'sess-1',
			title: '新标题'
		})

		auth.sse.close()
		await auth.app.close()
	})

	it('manages user subscriptions, unsubscribe cleanup, and close in SseHub', () => {
		const hub = new SseHub()
		const u1a = makeFakeResponse()
		const u1b = makeFakeResponse()
		const u2 = makeFakeResponse()

		const unsub1a = hub.subscribeUser('user-1', u1a.res)
		hub.subscribeUser('user-1', u1b.res)
		hub.subscribeUser('user-2', u2.res)

		hub.publishUser('user-1', 'session_status', { sessionId: 's1', status: 'running' })
		expect(u1a.chunks).toHaveLength(1)
		expect(u1b.chunks).toHaveLength(1)
		expect(u2.chunks).toHaveLength(0)

		unsub1a()
		hub.publishUser('user-1', 'session_title', { sessionId: 's1', title: 'updated' })
		expect(u1a.chunks).toHaveLength(1)
		expect(u1b.chunks).toHaveLength(2)
		expect(u2.chunks).toHaveLength(0)

		hub.close()
		expect(u1a.isEnded()).toBe(false)
		expect(u1b.isEnded()).toBe(true)
		expect(u2.isEnded()).toBe(true)
	})
})
