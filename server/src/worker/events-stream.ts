import type {FastifyBaseLogger} from 'fastify'
import type {UpStream} from '../protocol/protocol.ts'
import { WebSocket } from "ws";

export class AgentEventStream {
  private readonly wsUrl: string
  private readonly joinToken: string | null
  private readonly log: FastifyBaseLogger
  private readonly onFrame: (frame: UpStream) => void

  private socket: WebSocket | null = null
  private reconnectTimer: NodeJS.Timeout| null = null
  private closed = false
  private attempt  = 0

  constructor(
    agentHttpUrl: string,
    joinToken: string | null,
    log: FastifyBaseLogger,
    onFrame: (frame: UpStream) => void
    ) {
    const u = new URL(agentHttpUrl)
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
    u.pathname = '/agent/events'
    this.wsUrl = u.toString()
    this.joinToken = joinToken
    this.log = log
    this.onFrame = onFrame
  }

  start(): void {
    this.closed = false
    this.connect()
  }

  close(): void {
    this.closed = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }

    this.socket?.close()
    this.socket = null
  }

  subscribe(sessionId: string, fromSeq?: number): void {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      return
    }

    this.socket.send(JSON.stringify({ type: 'subscribe', session_id: sessionId, from_seq: fromSeq }))
  }

  private connect(): void {
    if (this.closed) {
      return
    }

    const headers: Record<string, string> = {}
    if (this.joinToken) {
      headers['Authorization'] = `Bearer ${this.joinToken}`
    }

    const ws = new WebSocket(this.wsUrl, { headers })
    this.socket = ws

    ws.on('open', () => {
      this.attempt = 0
      this.log.info({ wsUrl: this.wsUrl }, 'connected to worker agent event stream')
    })

    ws.on('message', (raw) => {
      try {
        const frame = JSON.parse(raw.toString('utf8')) as UpStream
        this.onFrame(frame)
      } catch(err) {
        this.log.warn({ err }, 'worker agent event  stream error')
      }
    })

    ws.on('error', (err) => {
      this.log.warn({ err: err.message }, 'worker agent event stream error')
    })

    ws.on('close', () => {
      if (this.socket === ws) {
        this.socket = null
      }
      if (!this.closed) {
        this.scheduleReconnect()
      }
    })
  }

  private scheduleReconnect(): void {
    const delayMs = Math.min(1000 * 2 ** this.attempt, 15_000)
    this.attempt += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delayMs)
  }

}
