// 单会话全双工 WS 路由与 /agent/status 测试
import websocket from '@fastify/websocket'
import Fastify, { type FastifyInstance } from 'fastify'
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { WebSocket } from 'ws'
import type { AgentConfig } from '../src/config.ts'
import type { DownFrame } from '../src/protocol/frames.ts'
import type { LoadSummary, SessionEventFrame, SessionServerFrame, SessionSummary } from '../src/protocol/protocol.ts'
import { EventRing } from '../src/protocol/ring.ts'
import { type EventHub, registerEventRoutes } from '../src/routes/events.routes.ts'
import { registerSystemRoutes } from '../src/routes/system.routes.ts'
import type { RouteContext } from '../src/routes/types.ts'
import type { ExitedSession, SessionManager } from '../src/session/manager.ts'
import type { SessionProcess } from '../src/session/process.ts'

class FakeSession {
	readonly epoch: string
	readonly ring: EventRing
	alive = true
	sentFrames: DownFrame[] = []
	private readonly sessionId: string

	constructor(sessionId: string, epoch: string, capacity = 2000) {
		this.sessionId = sessionId
		this.epoch = epoch
		this.ring = new EventRing(sessionId, capacity)
	}

	async send(frame: DownFrame): Promise<void> {
		this.sentFrames.push(frame)
	}

	summary(): SessionSummary {
		return {
			session_id: this.sessionId,
			user_id: 'u-1',
			epoch: this.epoch,
			pid: 12345,
			state: 'idle',
			started_at: '2026-01-01T00:00:00.000Z',
			last_seen_at: '2026-01-01T00:00:00.000Z',
		}
	}
}

class FakeManager {
	sessions = new Map<string, FakeSession>()
	exited = new Map<string, ExitedSession>()
	shutdownCalls: string[] = []

	get(id: string): SessionProcess | undefined {
		return this.sessions.get(id) as unknown as SessionProcess | undefined
	}

	getExited(id: string): ExitedSession | undefined {
		return this.exited.get(id)
	}

	async shutdown(id: string): Promise<boolean> {
		this.shutdownCalls.push(id)
		return this.sessions.delete(id)
	}

	summaries(): SessionSummary[] {
		return [...this.sessions.values()].map((s) => s.summary())
	}

	load(freeBytes: number): LoadSummary {
		return {
			sessions: this.sessions.size,
			max_sessions: 10,
			load1: 0.25,
			free_bytes: freeBytes,
		}
	}
}

async function createTestApp(joinToken: string | null = 'secret-token'): Promise<{
	app: FastifyInstance;
	baseUrl: string;
	wsUrl: string;
	manager: FakeManager;
	hub: EventHub;
}> {
	const app = Fastify({ logger: false })
	await app.register(websocket, { options: { maxPayload: 1024 * 1024 } })

	if (joinToken) {
		app.addHook('onRequest', async (request, reply) => {
			if (request.url.startsWith('/healthz')) {
				return
			}
			if (request.headers.authorization !== `Bearer ${joinToken}`) {
				await reply.code(401).send({ error: 'unauthorized' })
			}
		})
	}

	const manager = new FakeManager()
	const config: AgentConfig = {
		listen: '127.0.0.1:0',
		maxUploadBytes: 20 * 1024 * 1024,
		advertise: 'http://127.0.0.1:7000',
		usersRoot: '/tmp',
		sharedRoot: '/tmp',
		joinToken: joinToken ?? '',
		maxSessions: 10,
		defaultModel: { provider: 'deepseek', model: 'deepseek-chat', api: null, baseUrl: null, apiKey: null, maxTokens: null },
	}
	const ctx: RouteContext = {
		config,
		manager: manager as unknown as SessionManager,
		log: app.log,
	}

	await registerSystemRoutes(app, ctx)
	const hub = await registerEventRoutes(app, ctx)
	const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 })
	const wsUrl = baseUrl.replace(/^http:/, 'ws:')

	return { app, baseUrl, wsUrl, manager, hub }
}

function connectWs(
	url: string,
	headers?: Record<string, string>,
): Promise<{ ws: WebSocket; frames: SessionServerFrame[]; closeInfo: Promise<number> }> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(url, { headers })
		const frames: SessionServerFrame[] = []
		let resolved = false

		const closeInfo = new Promise<number>((resolveClose) => {
			ws.on('close', (code) => resolveClose(code))
		})

		ws.on('message', (raw: Buffer) => {
			frames.push(JSON.parse(raw.toString('utf8')) as SessionServerFrame)
		})

		ws.on('unexpected-response', (_req, res) => {
			res.resume()
			ws.terminate()
			if (!resolved) {
				resolved = true
				reject(new Error(`Unexpected server response: ${res.statusCode}`))
			}
		})

		ws.on('error', (err) => {
			if (!resolved) {
				resolved = true
				reject(err)
			}
		})

		ws.on('open', () => {
			if (!resolved) {
				resolved = true
				resolve({ ws, frames, closeInfo })
			}
		})
	})
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		if (predicate()) {
			return
		}
		await new Promise((r) => setTimeout(r, 10))
	}
	throw new Error('timed out waiting for condition')
}

describe('Agent per-session full-duplex WS & /agent/status', () => {
	const cleanups: Array<() => Promise<void>> = []

	afterEach(async () => {
		while (cleanups.length > 0) {
			const fn = cleanups.pop()
			if (fn) {
				await fn()
			}
		}
	})

	it('rejects unauthorized WS upgrade with 401', async () => {
		const { app, wsUrl, manager, hub } = await createTestApp('top-secret')
		cleanups.push(async () => {
			hub.close()
			await app.close()
		})
		manager.sessions.set('s-1', new FakeSession('s-1', 'e-1'))

		await assert.rejects(
			() => connectWs(`${wsUrl}/sessions/s-1`, { authorization: 'Bearer wrong' }),
			/Unexpected server response: 401/,
		)
	})

	it('rejects missing session with 404 before WS upgrade', async () => {
		const { app, wsUrl, hub } = await createTestApp(null)
		cleanups.push(async () => {
			hub.close()
			await app.close()
		})

		await assert.rejects(
			() => connectWs(`${wsUrl}/sessions/missing`),
			/Unexpected server response: 404/,
		)
	})

	it('replays buffered events from from_seq when epoch matches and streams live frames', async () => {
		const { app, wsUrl, manager, hub } = await createTestApp(null)
		cleanups.push(async () => {
			hub.close()
			await app.close()
		})

		const session = new FakeSession('s-1', 'epoch-1')
		for (let seq = 1; seq <= 3; seq++) {
			session.ring.push({
				type: 'event',
				session_id: 's-1',
				epoch: 'epoch-1',
				seq,
				kind: 'assistant_delta',
				payload: { text: `m${seq}` },
			})
		}
		manager.sessions.set('s-1', session)

		const { ws, frames } = await connectWs(`${wsUrl}/sessions/s-1?from_seq=2&epoch=epoch-1`)
		cleanups.push(async () => {
			if (ws.readyState === ws.OPEN) {
				ws.close()
			}
		})

		await waitFor(() => frames.length === 2)
		assert.deepEqual(
			frames.map((f) => (f.type === 'event' ? f.seq : -1)),
			[2, 3],
		)

		const liveFrame: SessionEventFrame = {
			type: 'event',
			session_id: 's-1',
			epoch: 'epoch-1',
			seq: 4,
			kind: 'assistant_delta',
			payload: { text: 'm4' },
		}
		session.ring.push(liveFrame)
		hub.publish('s-1', liveFrame)

		await waitFor(() => frames.length === 3)
		assert.equal(frames[2]?.type, 'event')
		if (frames[2]?.type === 'event') {
			assert.equal(frames[2].seq, 4)
		}
	})

	it('sends session_snapshot when epoch mismatches or from_seq is evicted', async () => {
		const { app, wsUrl, manager, hub } = await createTestApp(null)
		cleanups.push(async () => {
			hub.close()
			await app.close()
		})

		const session = new FakeSession('s-1', 'epoch-2', 2)
		for (let seq = 1; seq <= 4; seq++) {
			session.ring.push({
				type: 'event',
				session_id: 's-1',
				epoch: 'epoch-2',
				seq,
				kind: 'assistant_delta',
				payload: { text: String(seq) },
			})
		}
		manager.sessions.set('s-1', session)

		// Mismatched epoch -> snapshot
		const connA = await connectWs(`${wsUrl}/sessions/s-1?from_seq=3&epoch=epoch-1`)
		cleanups.push(async () => {
			if (connA.ws.readyState === connA.ws.OPEN) connA.ws.close()
		})

		await waitFor(() => connA.frames.length === 1)
		assert.equal(connA.frames[0]?.type, 'session_snapshot')
		if (connA.frames[0]?.type === 'session_snapshot') {
			assert.equal(connA.frames[0].epoch, 'epoch-2')
			assert.equal(connA.frames[0].latest_seq, 4)
		}

		// Evicted from_seq -> snapshot
		const connB = await connectWs(`${wsUrl}/sessions/s-1?from_seq=1&epoch=epoch-2`)
		cleanups.push(async () => {
			if (connB.ws.readyState === connB.ws.OPEN) connB.ws.close()
		})

		await waitFor(() => connB.frames.length === 1)
		assert.equal(connB.frames[0]?.type, 'session_snapshot')
	})

	it('handles full-duplex prompt/abort commands with immediate ack and forwards result', async () => {
		const { app, wsUrl, manager, hub } = await createTestApp(null)
		cleanups.push(async () => {
			hub.close()
			await app.close()
		})

		const session = new FakeSession('s-1', 'epoch-1')
		manager.sessions.set('s-1', session)

		const { ws, frames } = await connectWs(`${wsUrl}/sessions/s-1`)
		cleanups.push(async () => {
			if (ws.readyState === ws.OPEN) ws.close()
		})

		await waitFor(() => frames.length === 1) // initial session_snapshot

		ws.send(JSON.stringify({ type: 'prompt', req_id: 'r-1', text: 'hello', behavior: 'new' }))
		ws.send(JSON.stringify({ type: 'abort', req_id: 'r-2' }))
		ws.send(JSON.stringify({ type: 'bogus', req_id: 'r-3' }))

		await waitFor(() => frames.length === 4)
		assert.deepEqual(session.sentFrames, [
			{ type: 'prompt', req_id: 'r-1', text: 'hello', behavior: 'new', client_message_id: undefined },
			{ type: 'abort', req_id: 'r-2' },
		])

		const ack1 = frames.find((f) => f.type === 'ack' && f.req_id === 'r-1')
		const ack2 = frames.find((f) => f.type === 'ack' && f.req_id === 'r-2')
		const ack3 = frames.find((f) => f.type === 'ack' && f.req_id === 'r-3')
		assert.equal(ack1?.type === 'ack' && ack1.ok, true)
		assert.equal(ack2?.type === 'ack' && ack2.ok, true)
		assert.equal(ack3?.type === 'ack' && !ack3.ok, true)

		hub.publish('s-1', { type: 'result', session_id: 's-1', epoch: 'epoch-1', req_id: 'r-1', ok: true })
		await waitFor(() => frames.length === 5)
		assert.equal(frames[4]?.type, 'result')
	})

	it('pushes worker_exited and closes with code 1000 on session exit', async () => {
		const { app, wsUrl, manager, hub } = await createTestApp(null)
		cleanups.push(async () => {
			hub.close()
			await app.close()
		})

		const session = new FakeSession('s-1', 'epoch-1')
		manager.sessions.set('s-1', session)

		const { ws, frames, closeInfo } = await connectWs(`${wsUrl}/sessions/s-1`)
		cleanups.push(async () => {
			if (ws.readyState === ws.OPEN) ws.close()
		})

		await waitFor(() => frames.length === 1)
		hub.onSessionExit({ sessionId: 's-1', epoch: 'epoch-1', pid: 12345, code: 0, signal: null })

		const code = await closeInfo
		assert.equal(code, 1000)
		const last = frames[frames.length - 1]
		assert.equal(last?.type, 'worker_exited')
	})

	it('replays missing tail events and worker_exited when reconnecting to exited tombstone', async () => {
		const { app, wsUrl, manager, hub } = await createTestApp(null)
		cleanups.push(async () => {
			hub.close()
			await app.close()
		})

		const ring = new EventRing('s-1')
		ring.push({
			type: 'event',
			session_id: 's-1',
			epoch: 'epoch-1',
			seq: 1,
			kind: 'assistant_delta',
			payload: { text: 'a' },
		})
		ring.push({
			type: 'event',
			session_id: 's-1',
			epoch: 'epoch-1',
			seq: 2,
			kind: 'done',
			payload: { aborted: false },
		})

		manager.exited.set('s-1', {
			sessionId: 's-1',
			epoch: 'epoch-1',
			pid: 999,
			code: 0,
			signal: null,
			exitedAt: Date.now(),
			ring,
			summary: {
				session_id: 's-1',
				user_id: 'u-1',
				epoch: 'epoch-1',
				pid: 999,
				state: 'idle',
				started_at: '2026-01-01T00:00:00.000Z',
				last_seen_at: '2026-01-01T00:00:00.000Z',
			},
		})

		const { frames, closeInfo } = await connectWs(`${wsUrl}/sessions/s-1?from_seq=2&epoch=epoch-1`)
		const code = await closeInfo
		assert.equal(code, 1000)
		assert.equal(frames.length, 2)
		assert.equal(frames[0]?.type === 'event' && frames[0].seq === 2, true)
		assert.equal(frames[1]?.type, 'worker_exited')
	})

	it('GET /agent/status returns load and active sessions with epoch', async () => {
		const { app, manager, hub } = await createTestApp('secret-token')
		cleanups.push(async () => {
			hub.close()
			await app.close()
		})
		manager.sessions.set('s-1', new FakeSession('s-1', 'epoch-9'))

		const unauth = await app.inject({ method: 'GET', url: '/agent/status' })
		assert.equal(unauth.statusCode, 401)

		const res = await app.inject({
			method: 'GET',
			url: '/agent/status',
			headers: { authorization: 'Bearer secret-token' },
		})
		assert.equal(res.statusCode, 200)
		const body = res.json() as { at: string; load: LoadSummary; sessions: SessionSummary[] }
		assert.equal(body.load.sessions, 1)
		assert.equal(body.sessions[0]?.session_id, 's-1')
		assert.equal(body.sessions[0]?.epoch, 'epoch-9')
	})

	it('validates and forwards set_model with model_config over WS', async () => {
		const { app, wsUrl, manager, hub } = await createTestApp(null)
		cleanups.push(async () => {
			hub.close()
			await app.close()
		})

		const session = new FakeSession('s-1', 'epoch-1')
		manager.sessions.set('s-1', session)

		const { ws, frames } = await connectWs(`${wsUrl}/sessions/s-1`)
		cleanups.push(async () => {
			if (ws.readyState === ws.OPEN) ws.close()
		})

		await waitFor(() => frames.length === 1)

		ws.send(JSON.stringify({ type: 'set_model', req_id: 'm-bad', model: 'legacy' }))
		ws.send(
			JSON.stringify({
				type: 'set_model',
				req_id: 'm-ok',
				model_config: { provider: 'deepseek', model: 'deepseek-reasoner', thinking_level: 'high' },
			}),
		)

		await waitFor(() => frames.length === 3)
		const badAck = frames.find((f) => f.type === 'ack' && f.req_id === 'm-bad')
		const okAck = frames.find((f) => f.type === 'ack' && f.req_id === 'm-ok')
		assert.equal(badAck?.type === 'ack' && badAck.ok, false)
		assert.equal(okAck?.type === 'ack' && okAck.ok, true)
		assert.deepEqual(session.sentFrames, [
			{
				type: 'set_model',
				req_id: 'm-ok',
				model_config: { provider: 'deepseek', model: 'deepseek-reasoner', thinking_level: 'high' },
			},
		])
	})
})
