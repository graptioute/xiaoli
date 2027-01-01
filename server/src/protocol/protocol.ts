export type Seq = number

export type AgentSessionState = 'idle' | 'running' | 'stopping' | 'failed'

export type EventKind =
	'status'
	| 'assistant_delta'
	| 'thinking_delta'
	| 'tool_start'
	| 'tool_update'
	| 'tool_end'
	| 'usage'
	| 'title'
	| 'queue'
	| 'approval_requested'
	| 'approval_resolved'
	| 'error'
	| 'done'

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type ApprovalPolicy = 'ask' | 'never'
export type PermissionPreset = 'read-only' | 'workspace-write' | 'danger-full-access'
export type EffectivePermissionPreset = PermissionPreset | 'custom'
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
export type ApprovalDecision = 'allow_once' | 'reject'

export type RuntimePermissionConfig = {
	preset: PermissionPreset,
	sandbox_mode: SandboxMode,
	approval_policy: ApprovalPolicy
}

export type PendingApprovalPayload = {
	approval_id: string,
	call_id: string,
	tool_name: string,
	args_summary: unknown,
	target_mode?: SandboxMode,
	reason: string,
	created_at: string,
	expires_at: string
}

export type ApprovalResolvedPayload = {
	approval_id: string,
	call_id: string,
	outcome: ApprovalOutcome
}

export type LoadSummary = {
	sessions: number,
	max_sessions: number,
	load1: number,
	free_bytes: number
}

export type SessionSummary = {
	session_id: string,
	user_id: string,
	epoch: string,
	pid: number,
	state: AgentSessionState,
	started_at: string,
	last_seen_at: string,
	pending_approvals?: PendingApprovalPayload[]
}

export type AgentStatusResponse = {
	at: string,
	load: LoadSummary,
	sessions: SessionSummary[]
}

export type UpstreamEvent = {
	type: 'event',
	session_id: string,
	epoch: string,
	seq: Seq,
	kind: EventKind,
	payload: unknown
}

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export type ModelCompatConfig = {
	supportsStore?: boolean,
	maxTokensField?: 'max_completion_tokens' | 'max_tokens',
	thinkingFormat?: 'openai' | 'zai' | 'qwen' | 'qwen-chat-template' | 'deepseek',
	requiresReasoningContentOnAssistantMessages?: boolean
}

export type ModelCostConfig = {
	input: number,
	output: number,
	cacheRead: number,
	cacheWrite: number
}

export type RuntimeModelConfig = {
	provider: string,
	model: string,
	display_name?: string,
	api?: string,
	base_url?: string,
	api_key?: string,
	headers?: Record<string, string>,
	reasoning?: boolean,
	context_window?: number,
	max_tokens?: number,
	input?: ('text' | 'image')[],
	cost?: ModelCostConfig,
	compat?: ModelCompatConfig,
	thinking_level?: ThinkingLevel
}

export type AttachmentKind = 'image' | 'file'

export type MessageAttachment = {
	id: string,
	name: string,
	path: string,
	mime: string,
	size: number,
	kind: AttachmentKind
}

export type UploadedWorkspaceAttachment = MessageAttachment & {
	sha256: string
}

export type SessionClientFrame =
	| {
	type: 'prompt',
	req_id: string,
	text: string,
	attachments?: MessageAttachment[],
	behavior?: 'new' | 'steer' | 'follow_up',
	client_message_id?: string
}
	| { type: 'abort', req_id: string }
	| { type: 'compact', req_id: string }
	| { type: 'set_model', req_id: string, model_config: RuntimeModelConfig }
	| { type: 'set_permission', req_id: string, permission_config: RuntimePermissionConfig }
	| { type: 'approval_response', req_id: string, approval_id: string, outcome: 'allowed-once' | 'rejected' }
	| { type: 'shutdown', req_id: string }

export type SessionServerFrame =
	| UpstreamEvent
	| {
	type: 'session_snapshot',
	session_id: string,
	epoch: string,
	summary: SessionSummary,
	latest_seq: Seq
}
	| {
	type: 'ack',
	session_id: string,
	epoch: string,
	req_id: string,
	ok: boolean,
	error?: string
}
	| {
	type: 'result',
	session_id: string,
	epoch: string,
	req_id: string,
	ok: boolean,
	error?: string
}
	| {
	type: 'worker_exited',
	session_id: string,
	epoch: string,
	pid: number,
	exit_code: number | null,
	signal: string | null
}


export type EnsureSessionBody = {
	req_id: string,
	session_id: string,
	user_id: string,
	workspace_id: string,
	session_file?: string | null,
	model_config?: RuntimeModelConfig,
	permission_config?: RuntimePermissionConfig
}

export type EnsureSessionResponse = {
	req_id: string,
	ok: true,
	pid: number,
	epoch: string,
	reused: boolean,
	session_file: string,
	pi_session_id: string
}

export type SessionToolCallPart = {
	type: 'tool',
	callId: string,
	name: string,
	args: unknown,
	status: 'running' | 'done' | 'error',
	durationMs: number | null,
	result: unknown
}

export type SessionAssistantPart =
	| { type: 'thinking', text: string }
	| { type: 'text', text: string }
	| SessionToolCallPart
	| { type: 'error', message: string }

export type SessionMessageView = {
	id: string,
	role: 'user' | 'assistant',
	createdAt: string,
	text?: string,
	attachments?: MessageAttachment[],
	parts?: SessionAssistantPart[],
	aborted?: boolean,
	provider?: string,
	model?: string
}

export type AgentSessionMessagesResponse = {
	messages: SessionMessageView[],
	has_more: boolean,
	next_before: string | null
}

export type WorkspaceFileEntry = {
	name: string,
	path: string,
	kind: 'dir' | 'file',
	size: number,
	mtimeMs: number
}

export type WorkspaceDirListing = {
	path: string,
	exists: boolean,
	entries: WorkspaceFileEntry[]
}

export type WorkspaceFileContent =
	| {
	kind: 'text',
	path: string,
	name: string,
	size: number,
	mtimeMs: number,
	mime: string,
	content: string,
	truncated: boolean
}
	| {
	kind: 'image',
	path: string,
	name: string,
	size: number,
	mtimeMs: number,
	mime: string
}
	| {
	kind: 'binary' | 'too_large',
	path: string,
	name: string,
	size: number,
	mtimeMs: number,
	mime: string
}



