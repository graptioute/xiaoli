import type {Generated, Insertable, Selectable, Updateable} from 'kysely'

export type UserRole = 'admin' | 'member'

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
}

export type UserRow = Selectable<UsersTable>
export type NewUser = Insertable<UsersTable>
export type UserPatch = Updateable<UsersTable>

export type RefreshTokenRow = Selectable<RefreshTokensTable>
export type NewRefreshTokenRow = Insertable<RefreshTokensTable>


