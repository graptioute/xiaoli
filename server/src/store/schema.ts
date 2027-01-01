import type { Generated, Insertable, Selectable, Updateable } from 'kysely'

export type UserRole = 'admin' | 'member'
export type WorkspaceStatus = 'active' | 'archived' | 'deleted'
export type SessionStatus = 'idle' | 'starting' | 'running' | 'failed' | 'interrupted'
export type ApprovalAuditOutcome = 'pending' | 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
export type AttachmentKindRow = 'image' | 'file'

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
	workspace_attachments: WorkspaceAttachmentsTable,
	sessions: SessionsTable,
	approval_events: ApprovalEventsTable,
	message_receipts: MessageReceiptsTable,
	worker_sessions: WorkerSessionTable,
	model_providers: ModelProvidersTable,
	models: ModelsTable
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
	model_id: string | null,
	model: string | null,
	thinking: string | null,
	permission_preset: Generated<string>,
	sandbox_mode: Generated<string>,
	approval_policy: Generated<string>,
	last_run_at: Date | null,
	last_error: string | null,
	created_at: Date,
	updated_at: Date,
	pinned_at: Date | null,
	archived_at: Date | null,
}

export interface ApprovalEventsTable {
	id: string,
	approval_id: string,
	session_id: string,
	user_id: string,
	tool_name: string,
	tool_call_id: string,
	requested_mode: string | null,
	args_summary_json: unknown,
	reason: string | null,
	outcome: Generated<ApprovalAuditOutcome>,
	created_at: Date,
	decided_at: Date | null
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

export interface ModelProvidersTable {
	id: string,
	code: string,
	name: string,
	api: Generated<string>,
	base_url: string | null,
	api_key_enc: Buffer | null,
	headers_json: unknown,
	enabled: Generated<number>,
	sort_order: Generated<number>,
	created_at: Date,
	updated_at: Date,
}

export interface ModelsTable {
	id: string,
	provider_id: string,
	model_id: string,
	display_name: string,
	description: string | null,
	api: string | null,
	reasoning: Generated<number>,
	default_thinking: string | null,
	context_window: Generated<number>,
	max_tokens: Generated<number>,
	input_modalities_json: unknown,
	cost_json: unknown,
	compat_json: unknown,
	is_default: Generated<number>,
	enabled: Generated<number>,
	sort_order: Generated<number>,
	created_at: Date,
	updated_at: Date,
}

export interface WorkspaceAttachmentsTable {
	id: string,
	user_id: string,
	workspace_id: string,
	session_id: string | null,
	original_name: string,
	storage_path: string,
	mime_type: string,
	kind: AttachmentKindRow,
	size_bytes: number,
	sha256: string,
	created_at: Date,
	attached_at: Date | null,
	deleted_at: Date | null
}

export type WorkspaceRow = Selectable<WorkspacesTable>
export type NewWorkSpace = Insertable<WorkspacesTable>
export type WorkspaceAttachmentRow = Selectable<WorkspaceAttachmentsTable>
export type NewWorkspaceAttachment = Insertable<WorkspaceAttachmentsTable>
export type SessionRow = Selectable<SessionsTable>
export type NewSession = Insertable<SessionsTable>

export type ApprovalEventRow = Selectable<ApprovalEventsTable>
export type NewApprovalEvent = Insertable<ApprovalEventsTable>

export type ModelProviderRow = Selectable<ModelProvidersTable>
export type NewModelProvider = Insertable<ModelProvidersTable>
export type ModelProviderPatch = Updateable<ModelProvidersTable>

export type ModelRow = Selectable<ModelsTable>
export type NewModel = Insertable<ModelsTable>
export type ModelPatch = Updateable<ModelsTable>
