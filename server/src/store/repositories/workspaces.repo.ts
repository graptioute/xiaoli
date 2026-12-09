import type {DbExecutor} from '../db.ts'
import type {NewWorkSpace, WorkspaceRow} from '../schema.ts'


export async function listWorkspacesByUser(db: DbExecutor, userId: string) {
  return db.selectFrom('workspaces')
    .selectAll()
    .where('user_id', '=', userId)
    .where('status', '!=', 'deleted')
    .orderBy('updated_at', 'desc')
    .execute()
}


export async function findWorkspaceById(db: DbExecutor, id: string): Promise<WorkspaceRow | undefined> {
  return db.selectFrom('workspaces')
    .selectAll()
    .where('id', '=', id)
    .where('status', '!=', 'deleted')
    .executeTakeFirst()
}

export async function createWorkspace(db:  DbExecutor, row: NewWorkSpace): Promise<void> {
  await db.insertInto('workspaces').values(row).execute()
}


export async function updateWorkspace(
  db: DbExecutor,
  id: string,
  patch: {
    name?: string,
    description?: string | null,
    default_model?: string |null,
    default_thinking?: string |null
  }
  ): Promise<void> {
  await db.updateTable('workspaces')
    .set({
      ...patch,
      updated_at: new Date()
    })
    .where('id', '=', id)
    .execute()
}
