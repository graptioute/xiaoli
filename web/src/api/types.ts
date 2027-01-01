export type ApiFieldError = {
	field: string
	message: string
}

export type ApiResponse<T> = {
	code: string
	message: string
	data: T
}

export type ApiListData<T> = {
	items: T[]
}

export type UserRole = 'admin' | 'member'

export type PublicUser = {
	id: string
	username: string
	displayName: string
	role: UserRole
	mustChangePassword: boolean
}

export type WorkspaceView = {
	id: string
	name: string
	slug: string
	description: string | null
	status: string
	createdAt: string
	updatedAt: string
}

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type ApprovalPolicy = 'ask' | 'never'
export type PermissionPreset = 'read-only' | 'workspace-write' | 'danger-full-access'
export type EffectivePermissionPreset = PermissionPreset | 'custom'
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
export type ApprovalDecision = 'allow_once' | 'reject'

export type PendingApprovalItem = {
	approvalId: string
	callId: string
	toolName: string
	argsSummary: unknown
	targetMode?: SandboxMode
	reason: string
	createdAt: string
	expiresAt: string
}

export type SessionPermissionView = {
	preset: PermissionPreset
	sandboxMode: SandboxMode
	approvalPolicy: ApprovalPolicy
	effectivePreset: EffectivePermissionPreset
}

export type PublicModelView = {
	id: string
	providerCode: string
	providerName: string
	modelId: string
	displayName: string
	description: string | null
	reasoning: boolean
	defaultThinking: ThinkingLevel | null
	contextWindow: number
	maxTokens: number
	inputModalities: ('text' | 'image')[]
	isDefault: boolean
	sortOrder: number
}

export type SessionView = {
	id: string
	workspaceId: string
	title: string
	status: string
	modelId: string | null
	model: string | null
	thinking: string | null
	permissionPreset: PermissionPreset
	sandboxMode: SandboxMode
	approvalPolicy: ApprovalPolicy
	effectivePermissionPreset: EffectivePermissionPreset
	pendingApprovalCount: number
	lastError: string | null
	createdAt: string
	updatedAt: string
	pinnedAt: string | null
	archivedAt: string | null
}

export type AttachmentKind = 'image' | 'file'

export type MessageAttachment = {
	id: string
	name: string
	path: string
	mime: string
	size: number
	kind: AttachmentKind
}

export type MessageBehavior = 'new' | 'steer' | 'follow_up'

export type SendMessageInput = {
	text?: string
	attachmentIds?: string[]
	behavior?: MessageBehavior
	clientMessageId?: string
}

export type SendMessageResult = {
	accepted: boolean
	duplicated: boolean
	reqId: string | null
}

export type SseEventKind =
	| 'status'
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

export type SseSnapshotData = {
	sessionId: string
	status: string
	modelId: string | null
	model: string | null
	thinking: string | null
	permission?: SessionPermissionView
	pendingApprovals?: PendingApprovalItem[]
	epoch?: string | null
	latestSeq: number
	resumed?: boolean
}

export type SseModelChangedData = {
	sessionId: string
	modelId: string | null
	model: string | null
	thinking: string | null
}

export type SsePermissionChangedData = {
	sessionId: string
} & SessionPermissionView

export type SseEventEnvelope<T = unknown> = {
	sessionId: string
	epoch?: string
	seq: number
	kind: SseEventKind
	payload: T
}

export type UserSessionStatusEvent = {
	sessionId: string
	status: string
	kind: 'status' | 'done' | 'error' | 'worker_exited' | 'agent_offline'
	aborted?: boolean
	lastError?: string | null
	seq?: number
	epoch?: string
	updatedAt?: string
}

export type UserSessionTitleEvent = {
	sessionId: string
	title: string
	seq?: number
	epoch?: string
	updatedAt?: string
}

export type UserSessionModelEvent = {
	sessionId: string
	modelId: string | null
	model: string | null
	thinking: string | null
	updatedAt?: string
}

export type UserSessionPermissionEvent = SsePermissionChangedData & {
	updatedAt?: string
}

export type UserSessionApprovalEvent = {
	sessionId: string
	pendingCount: number
	updatedAt?: string
}

export type ToolCallPart = {
	type: 'tool'
	callId: string
	name: string
	args: unknown
	status: 'running' | 'done' | 'error'
	durationMs: number | null
	result: unknown
}

export type AssistantPart =
	| { type: 'thinking'; text: string }
	| { type: 'text'; text: string }
	| ToolCallPart
	| { type: 'error'; message: string }

export type ChatMessage = {
	id: string
	role: 'user' | 'assistant'
	createdAt: string
	text?: string
	attachments?: MessageAttachment[]
	behavior?: MessageBehavior
	parts?: AssistantPart[]
	streaming?: boolean
	aborted?: boolean
	provider?: string
	model?: string
}

export type QueueState = {
	steering: string[]
	followUp: string[]
}

export type SessionMessagesPage = {
	items: ChatMessage[]
	hasMore: boolean
	nextBefore: string | null
}

export type WorkspaceFileEntry = {
	name: string
	path: string
	kind: 'dir' | 'file'
	size: number
	mtimeMs: number
}

export type WorkspaceDirListing = {
	path: string
	exists: boolean
	entries: WorkspaceFileEntry[]
}

export type WorkspaceFileContent =
	| {
	kind: 'text'
	path: string
	name: string
	size: number
	mtimeMs: number
	mime: string
	content: string
	truncated: boolean
}
	| {
	kind: 'image'
	path: string
	name: string
	size: number
	mtimeMs: number
	mime: string
}
	| {
	kind: 'binary' | 'too_large'
	path: string
	name: string
	size: number
	mtimeMs: number
	mime: string
}
