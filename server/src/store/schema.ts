import type {Generated, Insertable, Selectable, Updateable} from 'kysely'

export type UserRole = 'admin' | 'member'
export type WorkspaceStatus = 'active' | 'archived' | 'deleted'
export type SessionStatus = 'idle' | 'starting' | 'running' | 'failed' | 'interrupted'

export interface UsersTable {
  id: string,
  username: string,
  display_name: string,
  role: UserRole,
  password_hash: string,
  must_change_password: Generated<number>,
  token_version: Generated<number>,
  os_user: string,
  uid: number | null,
  gid: number | null,
  disabled: Generated<number>,
  created_at: Date,
  last_login_at: Date | null
}

export interface UserIdentitiesTable {
  user_id: string,
  issuer: string,
  subject: string,
  created_at: Date
}


export interface RefreshTokensTable {
  id: string,
  user_id: string,
  family_id: string,
  token_hash: Buffer,
  replaced_by_id: string | null,
  expires_at: Date,
  revoked_at: Date | null,
  ip: string | null,
  user_agent: string | null,
  created_at: Date
}


export interface Database {
  users: UsersTable,
  user_identities: UserIdentitiesTable,
  refresh_tokens: RefreshTokensTable,
  workspaces: WorkspacesTable,
  sessions: SessionsTable,
  message_receipts: MessageReceiptsTable,
  worker_sessions: WorkerSessionTable
}

export type UserRow = Selectable<UsersTable>
export type NewUser = Insertable<UsersTable>
export type UserPatch = Updateable<UsersTable>

export type RefreshTokenRow = Selectable<RefreshTokensTable>
export type NewRefreshTokenRow = Insertable<RefreshTokensTable>


export interface WorkspacesTable {
  id: string,
  user_id: string,
  name: string,
  slug: string,
  path: string,
  description: string | null,
  default_model: string | null,
  default_thinking: string | null,
  settings_json: unknown,
  status: Generated<WorkspaceStatus>,
  created_at: Date,
  updated_at: Date,
  archived_at: Date | null,
  deleted_at: Date | null
}

export interface SessionsTable {
  id: string,
  user_id: string,
  workspace_id: string,
  title: string,
  pi_session_id: string | null,
  session_file: string | null,
  status: Generated<SessionStatus>,
  model: string | null,
  thinking: string | null,
  last_run_at: Date | null,
  last_error: string | null,
  created_at: Date,
  updated_at: Date,
  archived_at: Date | null,
}

export interface MessageReceiptsTable {
  id: string,
  session_id: string,
  client_message_id: string,
  created_at: Date
}

export interface WorkerSessionTable {
  session_id: string,
  pid: number,
  state: string,
  started_at: Date,
  last_seen_at: Date,
  lease_expires_at: Date,
}

export type WorkspaceRow = Selectable<WorkspacesTable>
export type NewWorkSpace = Insertable<WorkspacesTable>
export type SessionRow = Selectable<SessionsTable>
export type NewSession = Insertable<SessionsTable>
