import {afterEach, describe, expect, it} from 'vitest'
import type {FastifyBaseLogger} from 'fastify'
import type {IncomingMessage} from 'node:http'
import {type WebSocket, WebSocketServer} from 'ws'
import {AppError} from '../../src/lib/errors.ts'
import type {SessionClientFrame, SessionServerFrame} from '../../src/protocol/protocol.ts'
import {SessionConnectionPool} from '../../src/worker/transport/session-connection.ts'
import {SessionEventRing} from '../../src/worker/sse/ring.ts'

const noopLog = {
	info: () => undefined,
	warn: () => undefined,
	error: () => undefined,
	debug: () => undefined,
	fatal: () => undefined,
	trace: () => undefined,
	child: () => noopLog,
} as unknown as FastifyBaseLogger

async function startWsServer(opts?: {
	onUpgradeCheck?: (req: IncomingMessage) => number | null;
	onConnection?: (ws: WebSocket, req: IncomingMessage, count: number) => void;
}): Promise<{ wss: WebSocketServer; url: string; close: () => Promise<void> }> {
	let connCount = 0
	const wss = new WebSocketServer({
		host: '127.0.0.1',
		port: 0,
		verifyClient: (info, cb) => {
			const rejectCode = opts?.onUpgradeCheck?.(info.req) ?? null
			if (rejectCode !== null) {
				cb(false, rejectCode, 'Rejected')
				return
			}
			cb(true)
		},
	})

	wss.on('connection', (ws, req) => {
		connCount += 1
		opts?.onConnection?.(ws, req, connCount)
	})

	await new Promise<void>((resolve) => wss.once('listening', resolve))
	const addr = wss.address()
	if (!addr || typeof addr === 'string') {
		throw new Error('unexpected address')
	}

	return {
		wss,
		url: `http://127.0.0.1:${addr.port}`,
		close: async () => {
			for (const client of wss.clients) {
				client.terminate()
			}
			await new Promise<void>((resolve) => wss.close(() => resolve()))
		},
	}
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		if (predicate()) {
			return
		}
		await new Promise((r) => setTimeout(r, 15))
	}
	throw new Error('timed out waiting for condition')
}

describe('SessionConnectionPool & SessionEventRing', () => {
	const cleanups: Array<() => Promise<void>> = []

	afterEach(async () => {
		while (cleanups.length > 0) {
			const fn = cleanups.pop()
			if (fn) {
				await fn()
			}
		}
	})

	it('connects, sends prompt with ack, receives events, and deduplicates repeated seq', async () => {
		const receivedFrames: SessionServerFrame[] = []
		const serverReceived: SessionClientFrame[] = []

		const srv = await startWsServer({
			onConnection: (ws) => {
				ws.on('message', (raw) => {
					const cmd = JSON.parse(raw.toString('utf8')) as SessionClientFrame
					serverReceived.push(cmd)
					ws.send(JSON.stringify({ type: 'ack', session_id: 's-1', epoch: 'e-1', req_id: cmd.req_id, ok: true }))
					ws.send(
						JSON.stringify({
							type: 'event',
							session_id: 's-1',
							epoch: 'e-1',
							seq: 1,
							kind: 'assistant_delta',
							payload: { text: 'hi' },
						}),
					)
					// duplicate seq 1 should be ignored
					ws.send(
						JSON.stringify({
							type: 'event',
							session_id: 's-1',
							epoch: 'e-1',
							seq: 1,
							kind: 'assistant_delta',
							payload: { text: 'dup' },
						}),
					)
					ws.send(
						JSON.stringify({
							type: 'event',
							session_id: 's-1',
							epoch: 'e-1',
							seq: 2,
							kind: 'done',
							payload: { aborted: false },
						}),
					)
				})
			},
		})
		cleanups.push(srv.close)

		const pool = new SessionConnectionPool(srv.url, null, noopLog, (f) => receivedFrames.push(f))
		cleanups.push(async () => pool.closeAll())

		await pool.ensureConnected('s-1', 'e-1')
		await pool.sendCommand('s-1', { type: 'prompt', req_id: 'req-1', text: 'hello' })

		await waitFor(() => receivedFrames.length === 2)
		expect(serverReceived).toHaveLength(1)
		expect(serverReceived[0]?.type).toBe('prompt')
		expect(receivedFrames.map((f) => (f.type === 'event' ? f.seq : -1))).toEqual([1, 2])
	})

	it('reconnects with from_seq=lastSeq+1 and epoch after abnormal disconnect', async () => {
		const urls: string[] = []
		const received: SessionServerFrame[] = []

		const srv = await startWsServer({
			onConnection: (ws, req, count) => {
				urls.push(req.url ?? '')
				if (count === 1) {
					ws.send(
						JSON.stringify({
							type: 'event',
							session_id: 's-1',
							epoch: 'e-1',
							seq: 1,
							kind: 'assistant_delta',
							payload: { text: '1' },
						}),
					)
					setTimeout(() => ws.terminate(), 30)
				} else if (count === 2) {
					ws.send(
						JSON.stringify({
							type: 'event',
							session_id: 's-1',
							epoch: 'e-1',
							seq: 2,
							kind: 'assistant_delta',
							payload: { text: '2' },
						}),
					)
				}
			},
		})
		cleanups.push(srv.close)

		const pool = new SessionConnectionPool(srv.url, null, noopLog, (f) => received.push(f))
		cleanups.push(async () => pool.closeAll())

		await pool.ensureConnected('s-1', 'e-1')
		await waitFor(() => received.length === 2, 4000)

		expect(urls[0]).toContain('/sessions/s-1?from_seq=1&epoch=e-1')
		expect(urls[1]).toContain('/sessions/s-1?from_seq=2&epoch=e-1')
	})

	it('does not reconnect after worker_exited + close 1000 and removes session from pool', async () => {
		let connections = 0
		const received: SessionServerFrame[] = []

		const srv = await startWsServer({
			onConnection: (ws) => {
				connections += 1
				ws.send(
					JSON.stringify({
						type: 'worker_exited',
						session_id: 's-1',
						epoch: 'e-1',
						pid: 100,
						exit_code: 0,
						signal: null,
					}),
				)
				ws.close(1000, 'session exited')
			},
		})
		cleanups.push(srv.close)

		const pool = new SessionConnectionPool(srv.url, null, noopLog, (f) => received.push(f))
		cleanups.push(async () => pool.closeAll())

		await pool.ensureConnected('s-1', 'e-1')
		await waitFor(() => received.length === 1 && pool.activeSessionIds().length === 0)
		await new Promise((r) => setTimeout(r, 250))
		expect(connections).toBe(1)
		expect(received[0]?.type).toBe('worker_exited')
	})

	it('rejects with 404 AppError when upgrade returns 404 and does not reconnect', async () => {
		let attempts = 0
		const srv = await startWsServer({
			onUpgradeCheck: () => {
				attempts += 1
				return 404
			},
		})
		cleanups.push(srv.close)

		const pool = new SessionConnectionPool(srv.url, null, noopLog, () => undefined)
		cleanups.push(async () => pool.closeAll())

		await expect(pool.ensureConnected('missing', 'e-1')).rejects.toMatchObject({
			statusCode: 404,
		})
		await new Promise((r) => setTimeout(r, 200))
		expect(attempts).toBe(1)
		expect(pool.activeSessionIds()).toEqual([])
	})

	it('rejects pending sendCommand cleanly when socket drops before ack', async () => {
		const srv = await startWsServer({
			onConnection: (ws) => {
				ws.on('message', () => {
					ws.terminate()
				})
			},
		})
		cleanups.push(srv.close)

		const pool = new SessionConnectionPool(srv.url, null, noopLog, () => undefined)
		cleanups.push(async () => pool.closeAll())

		await pool.ensureConnected('s-1', 'e-1')
		await expect(
			pool.sendCommand('s-1', { type: 'prompt', req_id: 'req-drop', text: 'hi' }),
		).rejects.toBeInstanceOf(AppError)
	})

	it('resets SessionEventRing buffer and latestSeq on epoch change', () => {
		const ring = new SessionEventRing(10)
		ring.push({
			type: 'event',
			session_id: 's-1',
			epoch: 'e-1',
			seq: 1,
			kind: 'assistant_delta',
			payload: { text: 'a' },
		})
		ring.push({
			type: 'event',
			session_id: 's-1',
			epoch: 'e-1',
			seq: 2,
			kind: 'assistant_delta',
			payload: { text: 'b' },
		})
		expect(ring.latestSeq).toBe(2)

		// Duplicate seq in same epoch is ignored
		ring.push({
			type: 'event',
			session_id: 's-1',
			epoch: 'e-1',
			seq: 2,
			kind: 'assistant_delta',
			payload: { text: 'dup' },
		})
		expect(ring.since(1)).toHaveLength(2)

		// New epoch resets buffer
		ring.push({
			type: 'event',
			session_id: 's-1',
			epoch: 'e-2',
			seq: 1,
			kind: 'assistant_delta',
			payload: { text: 'fresh' },
		})
		expect(ring.epoch).toBe('e-2')
		expect(ring.latestSeq).toBe(1)
		expect(ring.since(1).map((f) => (f.payload as { text: string }).text)).toEqual(['fresh'])
	})

	it('sendCommandAndWaitResult resolves only after result ok=true and rejects on ack/result errors', async () => {
		const srv = await startWsServer({
			onConnection: (ws) => {
				ws.on('message', (raw) => {
					const cmd = JSON.parse(raw.toString('utf8')) as SessionClientFrame
					if (cmd.req_id === 'req-ok') {
						ws.send(JSON.stringify({ type: 'ack', session_id: 's-1', epoch: 'e-1', req_id: cmd.req_id, ok: true }))
						setTimeout(() => {
							ws.send(JSON.stringify({ type: 'result', session_id: 's-1', epoch: 'e-1', req_id: cmd.req_id, ok: true }))
						}, 20)
					} else if (cmd.req_id === 'req-res-fail') {
						ws.send(JSON.stringify({ type: 'ack', session_id: 's-1', epoch: 'e-1', req_id: cmd.req_id, ok: true }))
						setTimeout(() => {
							ws.send(
								JSON.stringify({
									type: 'result',
									session_id: 's-1',
									epoch: 'e-1',
									req_id: cmd.req_id,
									ok: false,
									error: 'invalid api key',
								}),
							)
						}, 20)
					} else if (cmd.req_id === 'req-ack-fail') {
						ws.send(
							JSON.stringify({
								type: 'ack',
								session_id: 's-1',
								epoch: 'e-1',
								req_id: cmd.req_id,
								ok: false,
								error: 'bad frame',
							}),
						)
					}
				})
			},
		})
		cleanups.push(srv.close)

		const pool = new SessionConnectionPool(srv.url, null, noopLog, () => undefined)
		cleanups.push(async () => pool.closeAll())

		await pool.ensureConnected('s-1', 'e-1')

		await pool.sendCommandAndWaitResult('s-1', {
			type: 'set_model',
			req_id: 'req-ok',
			model_config: { provider: 'deepseek', model: 'deepseek-chat' },
		})

		await expect(
			pool.sendCommandAndWaitResult('s-1', {
				type: 'set_model',
				req_id: 'req-res-fail',
				model_config: { provider: 'deepseek', model: 'deepseek-chat' },
			}),
		).rejects.toMatchObject({ message: 'invalid api key' })

		await expect(
			pool.sendCommandAndWaitResult('s-1', {
				type: 'set_model',
				req_id: 'req-ack-fail',
				model_config: { provider: 'deepseek', model: 'deepseek-chat' },
			}),
		).rejects.toMatchObject({ message: 'bad frame' })
	})

	it('applySnapshot advances baseline on the same epoch and planResume reports gaps', () => {
		const ring = new SessionEventRing(10)
		ring.syncEpoch('e-1')
		expect(ring.latestSeq).toBe(0)

		ring.applySnapshot('e-1', 2500)
		expect(ring.epoch).toBe('e-1')
		expect(ring.latestSeq).toBe(2500)

		expect(ring.planResume(100, 'e-1')).toEqual({
			resumed: false,
			replay: [],
			epoch: 'e-1',
			latestSeq: 2500,
		})
		expect(ring.planResume(2500, 'e-1')).toEqual({
			resumed: true,
			replay: [],
			epoch: 'e-1',
			latestSeq: 2500,
		})

		ring.push({
			type: 'event',
			session_id: 's-1',
			epoch: 'e-1',
			seq: 2501,
			kind: 'assistant_delta',
			payload: { text: 'after-snapshot' },
		})
		const resume = ring.planResume(2500, 'e-1')
		expect(resume.resumed).toBe(true)
		expect(resume.latestSeq).toBe(2501)
		expect(resume.replay.map((f) => f.seq)).toEqual([2501])
	})

	it('times out sendCommand with 504 AppError when server does not ack', async () => {
		const srv = await startWsServer({
			onConnection: () => undefined,
		})
		cleanups.push(srv.close)

		const pool = new SessionConnectionPool(srv.url, null, noopLog, () => undefined)
		cleanups.push(async () => pool.closeAll())

		await pool.ensureConnected('s-1', 'e-1')
		await expect(
			pool.sendCommand('s-1', { type: 'prompt', req_id: 'req-timeout', text: 'hi' }, 100),
		).rejects.toMatchObject({
			statusCode: 504,
		})
	})

	it('rejects pending sendCommand and does not reconnect when closeAll is called', async () => {
		let connections = 0
		const srv = await startWsServer({
			onConnection: () => {
				connections += 1
			},
		})
		cleanups.push(srv.close)

		const pool = new SessionConnectionPool(srv.url, null, noopLog, () => undefined)
		await pool.ensureConnected('s-1', 'e-1')

		const sendPromise = pool.sendCommand(
			's-1',
			{ type: 'prompt', req_id: 'req-close', text: 'hi' },
			2000,
		)
		pool.closeAll()

		await expect(sendPromise).rejects.toBeInstanceOf(AppError)
		await new Promise((r) => setTimeout(r, 200))
		expect(connections).toBe(1)
		expect(pool.activeSessionIds()).toEqual([])
	})

	it('attachIfNeeded reconnects when an existing connection switches epoch', async () => {
		const urls: string[] = []
		const srv = await startWsServer({
			onConnection: (_ws, req) => {
				urls.push(req.url ?? '')
			},
		})
		cleanups.push(srv.close)

		const pool = new SessionConnectionPool(srv.url, null, noopLog, () => undefined)
		cleanups.push(async () => pool.closeAll())

		await pool.ensureConnected('s-1', 'e-1')
		pool.attachIfNeeded('s-1', 'e-2')

		await waitFor(() => urls.length === 2, 3000)
		expect(urls[0]).toContain('/sessions/s-1?from_seq=1&epoch=e-1')
		expect(urls[1]).toContain('/sessions/s-1?from_seq=1&epoch=e-2')
	})
})
