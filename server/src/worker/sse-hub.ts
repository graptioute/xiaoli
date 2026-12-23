import type {ServerResponse} from 'node:http'
import type {UpstreamEvent} from '../protocol/protocol.ts'


const HEARTBEAT_MS = 15_000

export function formatSse(event: string, date: unknown, id?: number) {
	const lines: string[] = []
	if (id !== undefined) {
		lines.push(`id: ${id}`)
	}

	lines.push(`event: ${event}`)
	lines.push(`data: ${JSON.stringify(date)}`)

	return lines.join('\n') + '\n\n'
}


export class SseHub {
	private readonly clients = new Map<string, Set<ServerResponse>>()
	private readonly userClients = new Map<string, Set<ServerResponse>>()
	private readonly heartbeatTimer: NodeJS.Timeout

	constructor() {
		this.heartbeatTimer = setInterval(() => {
			const chunk = formatSse('heartbeat', { at: new Date().toISOString() })

			for (const set of this.clients.values()) {
				for (const res of set) {
					this.safeWrite(res, chunk, set)
				}
			}
			for (const set of this.userClients.values()) {
				for (const res of set) {
					this.safeWrite(res, chunk, set)
				}
			}
		}, HEARTBEAT_MS)
		this.heartbeatTimer.unref()
	}

	subscribe(sessionId: string, res: ServerResponse) {
		let set = this.clients.get(sessionId)
		if (!set) {
			set = new Set()
			this.clients.set(sessionId, set)
		}

		set.add(res)

		return () => {
			set.delete(res)
			if (set.size === 0) {
				this.clients.delete(sessionId)
			}
		}
	}

	subscribeUser(userId: string, res: ServerResponse) {
		let set = this.userClients.get(userId)
		if (!set) {
			set = new Set()
			this.userClients.set(userId, set)
		}

		set.add(res)

		return () => {
			set.delete(res)
			if (set.size === 0) {
				this.userClients.delete(userId)
			}
		}
	}

	publishEvent(frame: UpstreamEvent) {
		const set = this.clients.get(frame.session_id)
		if (!set || set.size === 0) {
			return
		}

		const chunk = formatSse(
			frame.kind,
			{
				sessionId: frame.session_id,
				epoch: frame.epoch,
				seq: frame.seq,
				kind: frame.kind,
				payload: frame.payload,
			},
			frame.seq
		)

		for (const res of set) {
			this.safeWrite(res, chunk, set)
		}
	}


	publishRaw(sessionId: string, event: string, payload: unknown): void {
		const set = this.clients.get(sessionId)
		if (!set || set.size === 0) {
			return
		}

		const chunk = formatSse(event, payload)
		for (const res of set) {
			this.safeWrite(res, chunk, set)
		}
	}

	publishUser(userId: string, event: string, payload: unknown): void {
		const set = this.userClients.get(userId)
		if (!set || set.size === 0) {
			return
		}

		const chunk = formatSse(event, payload)
		for (const res of set) {
			this.safeWrite(res, chunk, set)
		}
	}

	close(): void {
		clearInterval(this.heartbeatTimer)
		for (const set of this.clients.values()) {
			for (const res of set) {
				res.end()
			}
		}
		this.clients.clear()
		for (const set of this.userClients.values()) {
			for (const res of set) {
				res.end()
			}
		}
		this.userClients.clear()
	}


	private safeWrite(res: ServerResponse, chunk: string, set: Set<ServerResponse>) {
		if (res.writableEnded || res.destroyed) {
			set.delete(res)
			return
		}

		try {
			res.write(chunk)
		} catch {
			set.delete(res)
		}
	}

}
