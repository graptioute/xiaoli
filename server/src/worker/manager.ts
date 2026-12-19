import {SseHub} from './sse-hub.ts'
import {AgentClient} from './client.ts'
import type {
  AgentSessionMessagesResponse,
  SessionServerFrame,
  UpstreamEvent
} from '../protocol/protocol.ts'
import {SessionStreamPool} from './events-stream.ts'
import type {AppDb} from '../store/db.ts'
import type {FastifyBaseLogger} from 'fastify'
import {SessionEventRing} from './ring.ts'
import {uuidv7} from '../lib/id.ts'
import {updateSessionStatus} from '../store/repositories/sessions.repo.ts'

const DEFAULT_STATUS_POLL_MS = 10_000
const DEFAULT_OFFLINE_THRESHOLD_MS = 30_000

export class WorkerManager {
  readonly sse = new SseHub()
  private readonly client: AgentClient
  private readonly streams: SessionStreamPool
  private readonly db: AppDb
  private readonly log: FastifyBaseLogger
  private readonly rings = new Map<string, SessionEventRing>()
  private readonly statusPollMs: number
  private readonly offlineThresholdMs: number

  private pollTimer: NodeJS.Timeout | null = null
  private lastHealthyAt = 0
  private agentOffline = false

  constructor(params: {
    agentUrl: string,
    joinToken: string | null,
    db: AppDb,
    log: FastifyBaseLogger,
    statusPollMs?: number,
    offlineThresholdMs?: number,
  }) {
    this.db = params.db
    this.log = params.log
    this.statusPollMs = params.statusPollMs ?? DEFAULT_STATUS_POLL_MS
    this.offlineThresholdMs = params.offlineThresholdMs ?? DEFAULT_OFFLINE_THRESHOLD_MS
    this.client = new AgentClient(params.agentUrl, params.joinToken)
    this.streams = new SessionStreamPool(params.agentUrl, params.joinToken, params.log, (frame) => {
      this.handleSessionFrame(frame)
    })
  }

  start(): void {
    void this.pollAgentStatus()
    this.pollTimer = setInterval(() => {
      void this.pollAgentStatus()
    }, this.statusPollMs)
    this.pollTimer.unref()
  }

  close(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    this.streams.closeAll()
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
    sessionFile?: string | null,
    text: string,
    behaviour?: 'new' | 'steer' | 'follow_up',
    clientMessageId?: string
  }): Promise<{ reqId: string, sessionFile: string, piSessionId: string }> {
    const ensured = await this.client.ensureSession({
      req_id: uuidv7(),
      session_id: input.sessionId,
      user_id: input.userId,
      workspace_id: input.workspaceId,
      session_file: input.sessionFile ?? null,
    })

    this.getRing(input.sessionId).syncEpoch(ensured.epoch)
    await this.streams.ensureConnected(input.sessionId, ensured.epoch)

    const reqId = uuidv7()
    await this.streams.sendCommand(input.sessionId, {
      type: 'prompt',
      req_id: reqId,
      text: input.text,
      behavior: input.behaviour,
      client_message_id: input.clientMessageId
    })

    return {
      reqId,
      sessionFile: ensured.session_file,
      piSessionId: ensured.pi_session_id,
    }
  }

  getSessionMessages(params: {
    sessionId: string,
    userId: string,
    workspaceId: string,
    sessionFile?: string | null,
    limit?: number,
    before?: string
  }): Promise<AgentSessionMessagesResponse> {
    return this.client.getSessionMessages(params)
  }

  async abort(sessionId: string): Promise<void> {
    await this.streams.sendCommand(sessionId, {
      type: 'abort',
      req_id: uuidv7()
    })
  }

  async shutdown(sessionId: string) {
    await this.client.shutdownSession(sessionId).catch(() => undefined)
    this.streams.closeSession(sessionId)
    this.rings.delete(sessionId)
  }

  private async pollAgentStatus(): Promise<void> {
    try {
      const status = await this.client.getStatus()
      this.lastHealthyAt = Date.now()
      this.agentOffline = false

      for (const s of status.sessions) {
        if (s.state !== 'failed') {
          this.streams.attachIfNeeded(s.session_id, s.epoch)
        }
      }
    } catch (err) {
      this.log.warn({ err: (err as Error).message }, 'worker agent status poll failed')
      if (
        this.lastHealthyAt > 0 &&
        !this.agentOffline &&
        Date.now() - this.lastHealthyAt >= this.offlineThresholdMs
      ) {
        this.agentOffline = true
        for (const sid of this.streams.activeSessionIds()) {
          void updateSessionStatus(this.db, sid, 'interrupted', {
            lastError: 'worker agent unreachable'
          }).catch((dbErr) => {
            this.log.error({ err: dbErr, sessionId: sid }, 'failed to mark session interrupted on agent offline')
          })
          this.sse.publishRaw(sid, 'status', {
            sessionId: sid,
            state: 'interrupted',
          })
        }
      }
    }
  }

  private handleSessionFrame(frame: SessionServerFrame): void {
    if (frame.type === 'event') {
      this.onSessionEvent(frame)
      return
    }

    if (frame.type === 'session_snapshot') {
      this.getRing(frame.session_id).syncEpoch(frame.epoch, frame.latest_seq)
      return
    }

    if (frame.type === 'result') {
      if (!frame.ok) {
        this.log.warn({ sessionId: frame.session_id, reqId: frame.req_id, error: frame.error }, 'worker command result failed')
      }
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
