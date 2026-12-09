import {SseHub} from './sse-hub.ts'
import {AgentClient} from './client.ts'
import type {UpStream, UpstreamEvent} from '../protocol/protocol.ts'
import {AgentEventStream} from './events-stream.ts'
import type {AppDb} from '../store/db.ts'
import type {FastifyBaseLogger} from 'fastify'
import {SessionEventRing} from './ring.ts'
import {uuidv7} from '../lib/id.ts'
import {updateSessionStatus} from '../store/repositories/sessions.repo.ts'

export class WorkerManager {
  readonly sse = new SseHub()
  private readonly client : AgentClient
  private readonly stream : AgentEventStream
  private db: AppDb
  private log: FastifyBaseLogger
  private readonly rings = new Map<string, SessionEventRing>()

  constructor(params: {
    agentUrl: string,
    joinToken: string | null,
    db: AppDb,
    log: FastifyBaseLogger
  }) {
    this.db = params.db
    this.log = params.log
    this.client = new AgentClient(params.agentUrl, params.joinToken)
    this.stream = new AgentEventStream(params.agentUrl, params.joinToken, params.log, (frame) => {
      this.handleUpStream(frame)
    })
  }


  start(): void {
    this.stream.start()
  }

  close(): void {
    this.stream.close()
    this.sse.close()
  }

  getRing(sessionId: string): SessionEventRing {
    let ring = this.rings.get(sessionId)
    if (!ring) {
      ring = new SessionEventRing()
      this.rings.set(sessionId, ring)
    }

    return ring
  }

  async sendMessage(input: {
    sessionId: string,
    userId: string,
    workspaceId: string,
    text: string,
    behaviour?: 'new' | 'steer' | 'follow_up',
    clientMessageId?: string
  }): Promise<{ reqId: string }> {
    await this.client.ensureSession({
      req_id:uuidv7(),
      session_id: input.sessionId,
      user_id: input.userId,
      workspace_id: input.workspaceId
    })

    const reqId = uuidv7()
    await this.client.sendPrompt(input.sessionId, {
      req_id: reqId,
      text: input.text,
      behavior: input.behaviour,
      client_message_id: input.clientMessageId
    })

    return { reqId }
  }

  async abort(sessionId: string): Promise<void> {
    await this.client.abortSession(sessionId, uuidv7())
  }

  async shutdown(sessionId: string) {
    await this.client.shutdownSession(sessionId).catch(() => undefined)
    this.rings.delete(sessionId)
  }

  private handleUpStream(frame: UpStream): void {
    if (frame.type === 'event') {
      this.onSessionEvent(frame)
      return
    }

    if (frame.type === 'worker_exited') {
      const nextStatus = frame.exit_code === 0 ? 'idle' : 'interrupted'
      void updateSessionStatus(this.db, frame.session_id, nextStatus, {
        lastError: frame.exit_code === 0 ? null : `worker exited (${frame.exit_code ?? frame.signal ?? 'unknown'})`
      }).catch(err => {
        this.log.error({ err }, 'failed to sync worker_exited status')
      })

      this.sse.publishRaw(frame.session_id, 'status', {
        sessionId: frame.session_id,
        state: nextStatus,
      })
    }
  }

  private onSessionEvent(frame: UpstreamEvent): void {
    this.getRing(frame.session_id).push(frame)
    this.sse.publishEvent(frame)

    if (frame.kind === 'status') {
      void updateSessionStatus(this.db, frame.session_id, 'running', {
        lastRunAt: new Date()
      }).catch(err => {
        this.log.error({ err }, 'failed, to mark session running')
      })
    } else if (frame.kind === 'done') {
      void updateSessionStatus(this.db, frame.session_id, 'idle', { lastError: null })
        .catch((err) => {
          this.log.error({ err }, 'failed to mark session idle')
        })
    } else if (frame.kind === 'error') {
      const msg = (frame.payload as { message?: string } | null)?.message ?? 'unknown error'
      void updateSessionStatus(this.db, frame.session_id, 'failed', { lastError: msg })
        .catch(err => {
          this.log.error({ err }, 'failed to mark session failed')
        })
    }
  }

}
