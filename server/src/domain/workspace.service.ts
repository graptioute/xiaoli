import type {WorkspaceRow} from '../store/schema.ts'
import type {AppDb} from '../store/db.ts'
import {createWorkspace, findWorkspaceById, listWorkspacesByUser} from '../store/repositories/workspaces.repo.ts'
import {Errors} from '../lib/errors.ts'
import {uuidv7} from '../lib/id.ts'

export type WorkspaceView = {
  id: string,
  name: string,
  slug: string,
  description: string | null,
  defaultModel: string | null,
  defaultThinking: string | null,
  status: string,
  createdAt: string,
  updatedAt: string
}


function toView(row: WorkspaceRow): WorkspaceView {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    defaultModel: row.default_model,
    defaultThinking: row.default_thinking,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  }
}

function makeSlug(name: string, id: string): string {
  const base = name.trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return `${base || 'ws'}-${id.slice(-6)}`
}

export class WorkspaceService {
  private readonly db: AppDb

  constructor(db: AppDb) {
    this.db = db
  }

  async list(actorUserId: string): Promise<WorkspaceView[]> {
    const rows = await listWorkspacesByUser(this.db, actorUserId)
    return rows.map(toView)
  }

  async getOwned(actorUserId: string, workspaceId: string): Promise<WorkspaceRow> {
    const row = await findWorkspaceById(this.db, workspaceId)
    if (!row) {
      throw Errors.notFound('workspace not found')
    }

    if (row.user_id !== actorUserId) {
      throw Errors.forbidden('You do not own this workspace')
    }

    return row
  }

  async getDetail(actorUserId: string, workspaceId: string) {
    const row = await this.getOwned(actorUserId, workspaceId)
    return toView(row)
  }

  async create(
    actorUserId: string,
    input: { name: string, description?: string, defaultModel?: string, defaultThinking?: string },
  ): Promise<WorkspaceView> {
    const id = uuidv7()
    const now = new Date()
    const slug = makeSlug(input.name, id)
    const row : WorkspaceRow = {
      id,
      user_id: actorUserId,
      name: input.name.trim(),
      slug,
      path: `workspaces/${id}`,
      description: input.description?.trim() || null,
      default_model: input.defaultModel ?? null,
      default_thinking: input.defaultThinking ?? null,
      settings_json: null,
      status: 'active',
      created_at: now,
      updated_at: now,
      archived_at: null,
      deleted_at: null
    }

    await createWorkspace(this.db, row)
    return toView(row)
  }
}
