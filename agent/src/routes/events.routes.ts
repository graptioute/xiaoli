// 单会话全双工 WS 路由：GET /sessions/:id
// 下行接收 prompt / abort / compact / set_model / shutdown 并回 ack
// 上行推送 session_snapshot / event / result / worker_exited，支持按 from_seq + epoch 断线补发
import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import type { DownFrame } from '../protocol/frames.ts'
import type { SessionClientFrame, SessionServerFrame } from '../protocol/protocol.ts'
import { isValidMessageAttachment } from '../session/attachments.ts'
import type { SessionExitInfo } from '../session/process.ts'
import type { RouteContext, SessionParams, SessionStreamQuery } from './types.ts'

export type {SessionExitInfo}

const PING_MS = 15_000

type ClientConn = {
	socket: WebSocket;
	isAlive: boolean;
};

export type EventHub = {
	/** 向指定会话的所有订阅连接广播一帧 */
	publish: (sessionId: string, frame: SessionServerFrame) => void;
	/** 会话退出时发送 worker_exited 并正常关闭连接（code 1000） */
	onSessionExit: (info: SessionExitInfo) => void;
	/** 关闭全部连接与定时器，服务退出时调用 */
	close: () => void;
};

function sendFrame(socket: WebSocket, frame: SessionServerFrame): void {
	if (socket.readyState === socket.OPEN) {
		socket.send(JSON.stringify(frame))
	}
}

function parseFromSeq(raw: string | undefined): number | undefined {
	if (!raw) {
		return undefined
	}
	const n = Number(raw)
	if (!Number.isInteger(n) || n < 1) {
		return undefined
	}
	return n
}

function toDownFrame(msg: SessionClientFrame): DownFrame | null {
	switch (msg.type) {
		case 'prompt':
			return {
				type: 'prompt',
				req_id: msg.req_id,
				text: msg.text,
				...(msg.attachments && msg.attachments.length > 0 ? { attachments: msg.attachments } : {}),
				behavior: msg.behavior,
				client_message_id: msg.client_message_id,
			}
		case 'abort':
			return { type: 'abort', req_id: msg.req_id }
		case 'compact':
			return { type: 'compact', req_id: msg.req_id }
		case 'set_model':
			return {
				type: 'set_model',
				req_id: msg.req_id,
				model_config: msg.model_config,
			}
		case 'set_permission':
			return {
				type: 'set_permission',
				req_id: msg.req_id,
				permission_config: msg.permission_config,
			}
		case 'approval_response':
			return {
				type: 'approval_response',
				req_id: msg.req_id,
				approval_id: msg.approval_id,
				outcome: msg.outcome,
			}
		default:
			return null
	}
}

export async function registerEventRoutes(app: FastifyInstance, { manager }: RouteContext): Promise<EventHub> {
	const channels = new Map<string, Set<ClientConn>>()

	const pingTimer = setInterval(() => {
		for (const [sessionId, set] of channels) {
			for (const client of set) {
				if (client.socket.readyState !== client.socket.OPEN) {
					set.delete(client)
					continue
				}
				if (!client.isAlive) {
					set.delete(client)
					client.socket.terminate()
					continue
				}
				client.isAlive = false
				client.socket.ping()
			}
			if (set.size === 0) {
				channels.delete(sessionId)
			}
		}
	}, PING_MS)
	pingTimer.unref()

	function publish(sessionId: string, frame: SessionServerFrame): void {
		const set = channels.get(sessionId)
		if (!set || set.size === 0) {
			return
		}
		const payload = JSON.stringify(frame)
		for (const client of set) {
			if (client.socket.readyState === client.socket.OPEN) {
				client.socket.send(payload)
			} else {
				set.delete(client)
			}
		}
		if (set.size === 0) {
			channels.delete(sessionId)
		}
	}

	function onSessionExit(info: SessionExitInfo): void {
		const set = channels.get(info.sessionId)
		if (!set) {
			return
		}
		const frame: SessionServerFrame = {
			type: 'worker_exited',
			session_id: info.sessionId,
			epoch: info.epoch,
			pid: info.pid,
			exit_code: info.code,
			signal: info.signal,
		}
		const payload = JSON.stringify(frame)
		for (const client of set) {
			if (client.socket.readyState === client.socket.OPEN) {
				client.socket.send(payload)
				client.socket.close(1000, 'session exited')
			}
		}
		channels.delete(info.sessionId)
	}

	async function handleClientMessage(sessionId: string, socket: WebSocket, raw: Buffer): Promise<void> {
		let parsed: unknown
		try {
			parsed = JSON.parse(raw.toString('utf8'))
		} catch (error) {
			sendFrame(socket, {
				type: 'ack',
				session_id: sessionId,
				epoch: manager.get(sessionId)?.epoch ?? '',
				req_id: 'unknown',
				ok: false,
				error: (error as Error).message,
			})
			return
		}

		const candidate = parsed as Partial<SessionClientFrame> | null
		const reqId = typeof candidate?.req_id === 'string' && candidate.req_id.length > 0 ? candidate.req_id : null
		const cmdType = typeof candidate?.type === 'string' ? candidate.type : null
		const current = manager.get(sessionId)
		const epoch = current?.epoch ?? ''

		if (!reqId || !cmdType) {
			sendFrame(socket, {
				type: 'ack',
				session_id: sessionId,
				epoch,
				req_id: reqId ?? 'unknown',
				ok: false,
				error: 'invalid command frame: missing type or req_id',
			})
			return
		}

		if (!current || !current.alive) {
			sendFrame(socket, {
				type: 'ack',
				session_id: sessionId,
				epoch,
				req_id: reqId,
				ok: false,
				error: 'session not running',
			})
			return
		}

		if (cmdType === 'shutdown') {
			sendFrame(socket, {
				type: 'ack',
				session_id: sessionId,
				epoch: current.epoch,
				req_id: reqId,
				ok: true,
			})
			void manager.shutdown(sessionId)
			return
		}

		const msg = parsed as SessionClientFrame
		if (msg.type === 'prompt') {
			if (typeof msg.text !== 'string') {
				sendFrame(socket, {
					type: 'ack',
					session_id: sessionId,
					epoch: current.epoch,
					req_id: reqId,
					ok: false,
					error: 'prompt command requires string text',
				})
				return
			}
			const hasAttachments = msg.attachments !== undefined
			if (
				hasAttachments &&
				(!Array.isArray(msg.attachments) || !msg.attachments.every(isValidMessageAttachment))
			) {
				sendFrame(socket, {
					type: 'ack',
					session_id: sessionId,
					epoch: current.epoch,
					req_id: reqId,
					ok: false,
					error: 'prompt command contains invalid attachments',
				})
				return
			}
			if (msg.text.trim().length === 0 && (!msg.attachments || msg.attachments.length === 0)) {
				sendFrame(socket, {
					type: 'ack',
					session_id: sessionId,
					epoch: current.epoch,
					req_id: reqId,
					ok: false,
					error: 'prompt command requires non-empty text or attachments',
				})
				return
			}
		}

		if (
			msg.type === 'set_model' &&
			(!msg.model_config ||
				typeof msg.model_config.provider !== 'string' ||
				!msg.model_config.provider.trim() ||
				typeof msg.model_config.model !== 'string' ||
				!msg.model_config.model.trim())
		) {
			sendFrame(socket, {
				type: 'ack',
				session_id: sessionId,
				epoch: current.epoch,
				req_id: reqId,
				ok: false,
				error: 'set_model command requires model_config with provider and model',
			})
			return
		}

		if (
			msg.type === 'set_permission' &&
			(!msg.permission_config ||
				typeof msg.permission_config.preset !== 'string' ||
				typeof msg.permission_config.sandbox_mode !== 'string' ||
				typeof msg.permission_config.approval_policy !== 'string')
		) {
			sendFrame(socket, {
				type: 'ack',
				session_id: sessionId,
				epoch: current.epoch,
				req_id: reqId,
				ok: false,
				error: 'set_permission command requires permission_config with preset, sandbox_mode and approval_policy',
			})
			return
		}

		if (
			msg.type === 'approval_response' &&
			(typeof msg.approval_id !== 'string' ||
				!msg.approval_id.trim() ||
				(msg.outcome !== 'allowed-once' && msg.outcome !== 'rejected'))
		) {
			sendFrame(socket, {
				type: 'ack',
				session_id: sessionId,
				epoch: current.epoch,
				req_id: reqId,
				ok: false,
				error: 'approval_response command requires approval_id and outcome (allowed-once | rejected)',
			})
			return
		}

		const downFrame = toDownFrame(msg)
		if (!downFrame) {
			sendFrame(socket, {
				type: 'ack',
				session_id: sessionId,
				epoch: current.epoch,
				req_id: reqId,
				ok: false,
				error: `unsupported command: ${cmdType}`,
			})
			return
		}

		try {
			await current.send(downFrame)
			sendFrame(socket, {
				type: 'ack',
				session_id: sessionId,
				epoch: current.epoch,
				req_id: reqId,
				ok: true,
			})
		} catch (error) {
			sendFrame(socket, {
				type: 'ack',
				session_id: sessionId,
				epoch: current.epoch,
				req_id: reqId,
				ok: false,
				error: (error as Error).message,
			})
		}
	}

	app.get(
		'/sessions/:id',
		{
			websocket: true,
			preHandler: async (request, reply) => {
				const { id } = request.params as SessionParams
				if (!manager.get(id) && !manager.getExited(id)) {
					await reply.code(404).send({ error: 'session not running' })
				}
			},
		},
		(socket, request) => {
			const { id } = request.params as SessionParams
			const query = (request.query ?? {}) as SessionStreamQuery
			const fromSeq = parseFromSeq(query.from_seq)
			const clientEpoch = query.epoch

			const session = manager.get(id)
			if (!session) {
				const exited = manager.getExited(id)
				if (!exited) {
					socket.close(1000, 'session not running')
					return
				}
				if (fromSeq !== undefined && (!clientEpoch || clientEpoch === exited.epoch)) {
					if (exited.ring.has(fromSeq)) {
						for (const frame of exited.ring.since(fromSeq)) {
							sendFrame(socket, frame)
						}
					} else {
						sendFrame(socket, {
							type: 'session_snapshot',
							session_id: id,
							epoch: exited.epoch,
							summary: exited.summary,
							latest_seq: exited.ring.next - 1,
						})
					}
				}
				sendFrame(socket, {
					type: 'worker_exited',
					session_id: id,
					epoch: exited.epoch,
					pid: exited.pid,
					exit_code: exited.code,
					signal: exited.signal,
				})
				socket.close(1000, 'session exited')
				return
			}

			// 同步完成补发/快照并立即登记订阅，避免中间窗口漏事件或重复推送
			const epochMatches = !clientEpoch || clientEpoch === session.epoch
			if (fromSeq !== undefined && epochMatches && session.ring.has(fromSeq)) {
				for (const frame of session.ring.since(fromSeq)) {
					sendFrame(socket, frame)
				}
			} else {
				sendFrame(socket, {
					type: 'session_snapshot',
					session_id: id,
					epoch: session.epoch,
					summary: session.summary(),
					latest_seq: session.ring.next - 1,
				})
			}

			const client: ClientConn = { socket, isAlive: true }
			let set = channels.get(id)
			if (!set) {
				set = new Set()
				channels.set(id, set)
			}
			set.add(client)

			socket.on('pong', () => {
				client.isAlive = true
			})

			const dispose = () => {
				set.delete(client)
				if (set.size === 0) {
					channels.delete(id)
				}
			}
			socket.on('close', dispose)
			socket.on('error', dispose)

			socket.on('message', (raw: Buffer) => {
				void handleClientMessage(id, socket, raw)
			})
		},
	)

	return {
		publish,
		onSessionExit,
		close: () => {
			clearInterval(pingTimer)
			for (const set of channels.values()) {
				for (const client of set) {
					if (client.socket.readyState === client.socket.OPEN || client.socket.readyState === client.socket.CONNECTING) {
						client.socket.close(1001, 'agent shutting down')
					}
				}
			}
			channels.clear()
		},
	}
}
