import type {SessionRow} from '../store/schema.ts'
import type {AppDb} from '../store/db.ts'
import type {WorkspaceService} from './workspace.service.ts'
import type {WorkerManager} from '../worker/manager.ts'
import type {SessionMessageView} from '../protocol/protocol.ts'
import {
  createSession,
  findSessionById,
  listSessionByWorkspace,
  tryInsertMessageReceipt,
  updateSessionBinding,
  updateSessionStatus
} from '../store/repositories/sessions.repo.ts'
import {Errors} from '../lib/errors.ts'
import {uuidv7} from '../lib/id.ts'

export type SessionView = {
  id: string,
  workspaceId: string,
  title: string,
  status: string,
  model: string | null,
  thinking: string | null,
  lastError: string | null,
  createdAt: string,
  updatedAt: string
}


function defaultSessionFile(workspaceId: string, sessionId: string): string {
  return `sessions/${workspaceId}/${sessionId}.jsonl`
}

function toView(row: SessionRow): SessionView {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    title: row.title,
    status: row.status,
    model: row.model,
    thinking: row.thinking,
    lastError: row.last_error,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  }
}


export class SessionService {
  private readonly db: AppDb
  private readonly workspaces: WorkspaceService
  private readonly workers: WorkerManager

  constructor(db: AppDb, workspaces: WorkspaceService, workers: WorkerManager) {
    this.db = db
    this.workspaces = workspaces
    this.workers = workers
  }

  async getOwned(actorUserId: string, sessionId: string): Promise<SessionRow> {
    const row = await findSessionById(this.db, sessionId)
    if (!row) {
      throw Errors.notFound('Session not found')
    }

    if (row.user_id !== actorUserId) {
      throw Errors.forbidden('You do not own this session')
    }

    return row
  }

  async list(actorUserId: string, workspaceId: string): Promise<SessionView[]> {
    await this.workspaces.getOwned(actorUserId, workspaceId)
    const rows = await listSessionByWorkspace(this.db, workspaceId)
    return rows.map(toView)
  }

  async create(actorUserId: string, workspaceId: string, title?: string) {
    const ws = await this.workspaces.getOwned(actorUserId, workspaceId)
    const id = uuidv7()
    const now = new Date()

    const row : SessionRow = {
      id,
      user_id: actorUserId,
      workspace_id: workspaceId,
      title: title?.trim() || '新会话',
      pi_session_id: null,
      session_file: defaultSessionFile(workspaceId, id),
      status: 'idle',
      model: ws.default_model,
      thinking: ws.default_thinking,
      last_run_at: null,
      last_error: null,
      created_at: now,
      updated_at: now,
      archived_at: null
    }

    await createSession(this.db, row)
    return toView(row)
  }


  async getDetail(actorUserId: string, sessionId: string): Promise<SessionView> {
    return toView(await this.getOwned(actorUserId, sessionId))
  }

  async getMessages(
    actorUserId: string,
    sessionId: string,
    query: { limit?: number, before?: string }
  ): Promise<{ messages: SessionMessageView[], hasMore: boolean, nextBefore: string | null }> {
    const session = await this.getOwned(actorUserId, sessionId)
    const sessionFile = session.session_file ?? defaultSessionFile(session.workspace_id, session.id)
    const res = await this.workers.getSessionMessages({
      sessionId: session.id,
      userId: session.user_id,
      workspaceId: session.workspace_id,
      sessionFile,
      limit: query.limit,
      before: query.before,
    })
    return {
      messages: res.messages,
      hasMore: res.has_more,
      nextBefore: res.next_before,
    }
  }

  async sendMessage(
    actorUserId: string,
    sessionId: string,
    input: { text: string, behavior?: 'new' | 'steer' | 'follow_up', clientMessageId?: string }
  ): Promise<{ accepted: boolean, duplicated: boolean, reqId: string | null }> {
    const session = await this.getOwned(actorUserId, sessionId)

    if (input.clientMessageId) {
      const inserted = await tryInsertMessageReceipt(this.db, {
        id: uuidv7(),
        sessionId: session.id,
        clientMessageId: input.clientMessageId,
        createAt: new Date()
      })

      if (!inserted) {
        return { accepted: true, duplicated: true, reqId: null}
      }
    }

    await updateSessionStatus(this.db, session.id, 'starting')

    const expectedSessionFile = session.session_file ?? defaultSessionFile(session.workspace_id, session.id)
    const { reqId, sessionFile, piSessionId } = await this.workers.sendMessage({
      sessionId: session.id,
      userId: session.user_id,
      workspaceId: session.workspace_id,
      sessionFile: expectedSessionFile,
      text: input.text,
      behaviour: input.behavior,
      clientMessageId: input.clientMessageId
    })

    const nextFile = sessionFile || expectedSessionFile
    if (
      session.session_file !== nextFile ||
      (piSessionId && session.pi_session_id !== piSessionId)
    ) {
      await updateSessionBinding(this.db, session.id, {
        sessionFile: nextFile,
        piSessionId: piSessionId || session.pi_session_id,
      })
    }

    return { accepted: true, duplicated: false, reqId }
  }

  async abort(actorUserId: string, sessionId: string) {
    const session = await this.getOwned(actorUserId, sessionId)
    await this.workers.abort(session.id)
  }
}
