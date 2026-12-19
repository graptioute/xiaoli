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
  updateSessionArchive,
  updateSessionBinding,
  updateSessionPin,
  updateSessionStatus,
  updateSessionTitle,
  type SessionArchiveFilter,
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
  updatedAt: string,
  pinnedAt: string | null,
  archivedAt: string | null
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
    updatedAt: row.updated_at.toISOString(),
    pinnedAt: row.pinned_at ? row.pinned_at.toISOString() : null,
    archivedAt: row.archived_at ? row.archived_at.toISOString() : null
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

  async list(
    actorUserId: string,
    workspaceId: string,
    options?: { archived?: SessionArchiveFilter },
  ): Promise<SessionView[]> {
    await this.workspaces.getOwned(actorUserId, workspaceId)
    const rows = await listSessionByWorkspace(this.db, workspaceId, options)
    return rows.map(toView)
  }

  async create(actorUserId: string, workspaceId: string, title?: string) {
    await this.workspaces.getOwned(actorUserId, workspaceId)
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
      model: null,
      thinking: null,
      last_run_at: null,
      last_error: null,
      created_at: now,
      updated_at: now,
      pinned_at: null,
      archived_at: null
    }

    await createSession(this.db, row)
    return toView(row)
  }


  async getDetail(actorUserId: string, sessionId: string): Promise<SessionView> {
    return toView(await this.getOwned(actorUserId, sessionId))
  }

  async setPinned(actorUserId: string, sessionId: string, pinned: boolean): Promise<SessionView> {
    const session = await this.getOwned(actorUserId, sessionId)
    if (pinned && session.archived_at !== null) {
      throw Errors.badRequest('已归档的会话不能置顶，请先取消归档')
    }
    const pinnedAt = pinned ? (session.pinned_at ?? new Date()) : null
    await updateSessionPin(this.db, session.id, pinnedAt)
    return toView({ ...session, pinned_at: pinnedAt })
  }

  async setArchived(actorUserId: string, sessionId: string, archived: boolean): Promise<SessionView> {
    const session = await this.getOwned(actorUserId, sessionId)
    if (archived && (session.status === 'running' || session.status === 'starting')) {
      throw Errors.conflict('会话正在运行中，请先停止后再归档')
    }
    const archivedAt = archived ? (session.archived_at ?? new Date()) : null
    const pinnedAt = archived ? null : session.pinned_at
    await updateSessionArchive(this.db, session.id, archivedAt)
    return toView({ ...session, archived_at: archivedAt, pinned_at: pinnedAt })
  }

  async rename(actorUserId: string, sessionId: string, title: string): Promise<SessionView> {
    const session = await this.getOwned(actorUserId, sessionId)
    const trimmed = title.trim()
    if (!trimmed) {
      throw Errors.badRequest('会话标题不能为空')
    }
    await updateSessionTitle(this.db, session.id, trimmed)
    return toView({ ...session, title: trimmed, updated_at: new Date() })
  }

  async updateFlags(
    actorUserId: string,
    sessionId: string,
    patch: { title?: string, pinned?: boolean, archived?: boolean },
  ): Promise<SessionView> {
    if (
      patch.title === undefined &&
      patch.pinned === undefined &&
      patch.archived === undefined
    ) {
      throw Errors.badRequest('至少需要提供 title、pinned 或 archived 字段')
    }
    if (patch.archived === true && patch.pinned === true) {
      throw Errors.badRequest('归档会话不能同时置顶')
    }

    let result: SessionView | null = null
    if (patch.title !== undefined) {
      result = await this.rename(actorUserId, sessionId, patch.title)
    }
    if (patch.archived !== undefined) {
      result = await this.setArchived(actorUserId, sessionId, patch.archived)
    }
    if (patch.pinned !== undefined) {
      result = await this.setPinned(actorUserId, sessionId, patch.pinned)
    }
    return result!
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
    if (session.archived_at !== null) {
      throw Errors.conflict('会话已归档，请先取消归档后再发送消息')
    }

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
