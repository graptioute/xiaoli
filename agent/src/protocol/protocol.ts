// 平台帧类型：控制面 ↔ Worker Agent 的 REST 指令与 WS 事件流
// 与 server/src/worker/protocol.ts 字段一一对应；两边各自实现，靠集成测试守。

/** 控制面下发的事件序号，会话内单调递增 */
export type Seq = number;

/** 会话进程状态，对应 docs/design.md §6.3 */
export type SessionState = 'idle' | 'running' | 'stopping' | 'failed';

/** 归一化后的事件种类，对应 docs/design.md §8.3.4 */
export type EventKind =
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
	| 'done';

/** 权限模式底层旋钮：操作影响面边界 */
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';

/** 权限模式底层旋钮：审批交互策略 */
export type ApprovalPolicy = 'ask' | 'never';

/** 面向用户的命名权限预设 */
export type PermissionPreset = 'read-only' | 'workspace-write' | 'danger-full-access';

/** 有效权限预设（含只读派生展示态 custom） */
export type EffectivePermissionPreset = PermissionPreset | 'custom';

/** 审批结果封闭联合类型 */
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable';

/** 用户审批决策 */
export type ApprovalDecision = 'allow_once' | 'reject';

/** 运行时权限配置（控制面下发给 Worker） */
export type RuntimePermissionConfig = {
	preset: PermissionPreset;
	sandbox_mode: SandboxMode;
	approval_policy: ApprovalPolicy;
};

/** 挂起审批事件载荷（Agent ↔ Server 保持 snake_case） */
export type PendingApprovalPayload = {
	approval_id: string;
	call_id: string;
	tool_name: string;
	args_summary: unknown;
	target_mode?: SandboxMode;
	reason: string;
	created_at: string;
	expires_at: string;
};

/** 审批已决事件载荷 */
export type ApprovalResolvedPayload = {
	approval_id: string;
	call_id: string;
	outcome: ApprovalOutcome;
};

/** 上行事件帧：包含会话运行期间的单条事件 */
export type SessionEventFrame = {
	type: 'event';
	session_id: string;
	epoch: string;
	seq: Seq;
	kind: EventKind;
	payload: unknown;
};

/** 思考级别 */
export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** OpenAI 兼容层参数 */
export type ModelCompatConfig = {
	supportsStore?: boolean;
	maxTokensField?: 'max_completion_tokens' | 'max_tokens';
	thinkingFormat?: 'openai' | 'zai' | 'qwen' | 'qwen-chat-template' | 'deepseek';
	requiresReasoningContentOnAssistantMessages?: boolean;
};

/** 模型单价配置（美元 / 百万 token） */
export type ModelCostConfig = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
};

/** 运行时模型配置（由控制面解密后通过内存下发，绝不落盘） */
export type RuntimeModelConfig = {
	provider: string;
	model: string;
	display_name?: string;
	api?: string;
	base_url?: string;
	api_key?: string;
	headers?: Record<string, string>;
	reasoning?: boolean;
	context_window?: number;
	max_tokens?: number;
	input?: ('text' | 'image')[];
	cost?: ModelCostConfig;
	compat?: ModelCompatConfig;
	thinking_level?: ThinkingLevel;
};

/** 附件种类 */
export type AttachmentKind = 'image' | 'file';

/** 随消息流转的附件元信息（不携带二进制/base64） */
export type MessageAttachment = {
	id: string;
	name: string;
	path: string;
	mime: string;
	size: number;
	kind: AttachmentKind;
};

/** Agent 上传落盘接口返回体，附带校验和 */
export type UploadedWorkspaceAttachment = MessageAttachment & {
	sha256: string;
};

/** 单会话全双工 WS 的下行帧（控制面 → Agent） */
export type SessionClientFrame =
	| {
	type: 'prompt';
	req_id: string;
	text: string;
	attachments?: MessageAttachment[];
	behavior?: 'new' | 'steer' | 'follow_up';
	client_message_id?: string;
}
	| { type: 'abort'; req_id: string }
	| { type: 'compact'; req_id: string }
	| { type: 'set_model'; req_id: string; model_config: RuntimeModelConfig }
	| { type: 'set_permission'; req_id: string; permission_config: RuntimePermissionConfig }
	| {
	type: 'approval_response';
	req_id: string;
	approval_id: string;
	outcome: 'allowed-once' | 'rejected';
}
	| { type: 'shutdown'; req_id: string };

/** 单会话全双工 WS 的上行帧（Agent → 控制面） */
export type SessionServerFrame =
	| SessionEventFrame
	| {
	type: 'session_snapshot';
	session_id: string;
	epoch: string;
	summary: SessionSummary;
	latest_seq: Seq;
}
	| {
	type: 'ack';
	session_id: string;
	epoch: string;
	req_id: string;
	ok: boolean;
	error?: string;
}
	| {
	type: 'result';
	session_id: string;
	epoch: string;
	req_id: string;
	ok: boolean;
	error?: string;
}
	| {
	type: 'worker_exited';
	session_id: string;
	epoch: string;
	pid: number;
	exit_code: number | null;
	signal: string | null;
};

/** 心跳与 status 里携带的本机负载，用于控制面调度和告警 */
export type LoadSummary = {
	sessions: number;
	max_sessions: number;
	load1: number;
	free_bytes: number;
};

/** 单个会话进程的对外摘要 */
export type SessionSummary = {
	session_id: string;
	user_id: string;
	epoch: string;
	pid: number;
	state: SessionState;
	started_at: string;
	last_seen_at: string;
	pending_approvals?: PendingApprovalPayload[];
};

/** GET /agent/status 的响应体 */
export type AgentStatusResponse = {
	at: string;
	load: LoadSummary;
	sessions: SessionSummary[];
};

/** 下行指令的响应，req_id 由控制面生成，用于对应请求 */
export type Result = { ok: true; req_id: string } | { ok: false; req_id: string; error: string };

/** POST /sessions 的请求体，等价于旧协议的 ensure_session 帧 */
export type EnsureSessionBody = {
	req_id: string;
	session_id: string;
	user_id: string;
	workspace_id: string;
	session_file?: string | null;
	model_config?: RuntimeModelConfig;
	permission_config?: RuntimePermissionConfig;
	provider?: string;
	model?: string;
	api?: string;
	base_url?: string;
	api_key?: string;
	max_tokens?: number;
	thinking_level?: ThinkingLevel;
};

/** POST /sessions 的响应体 */
export type EnsureSessionResponse = {
	req_id: string;
	ok: true;
	pid: number;
	epoch: string;
	reused: boolean;
	session_file: string;
	pi_session_id: string;
};

/** 历史消息中的工具调用块 */
export type HistoryToolCallPart = {
	type: 'tool';
	callId: string;
	name: string;
	args: unknown;
	status: 'running' | 'done' | 'error';
	durationMs: number | null;
	result: unknown;
};

/** 历史消息中的助手内容片段 */
export type HistoryAssistantPart =
	| { type: 'thinking'; text: string }
	| { type: 'text'; text: string }
	| HistoryToolCallPart
	| { type: 'error'; message: string };

/** 单条归并后的历史消息，字段与前端 ChatMessage 对齐 */
export type HistoryMessage = {
	id: string;
	role: 'user' | 'assistant';
	createdAt: string;
	text?: string;
	attachments?: MessageAttachment[];
	parts?: HistoryAssistantPart[];
	aborted?: boolean;
	provider?: string;
	model?: string;
};

/** GET /sessions/:id/messages 的响应体 */
export type SessionMessagesResponse = {
	messages: HistoryMessage[];
	has_more: boolean;
	next_before: string | null;
};

/** Workspace 目录项 */
export type WorkspaceFileEntry = {
	name: string;
	path: string;
	kind: 'dir' | 'file';
	size: number;
	mtimeMs: number;
};

/** GET /workspaces/:workspaceId/files 的响应体 */
export type WorkspaceDirListing = {
	path: string;
	exists: boolean;
	entries: WorkspaceFileEntry[];
};

/** GET /workspaces/:workspaceId/files/content 的响应体 */
export type WorkspaceFileContent =
	| {
	kind: 'text';
	path: string;
	name: string;
	size: number;
	mtimeMs: number;
	mime: string;
	content: string;
	truncated: boolean;
}
	| {
	kind: 'image';
	path: string;
	name: string;
	size: number;
	mtimeMs: number;
	mime: string;
}
	| {
	kind: 'binary' | 'too_large';
	path: string;
	name: string;
	size: number;
	mtimeMs: number;
	mime: string;
};
