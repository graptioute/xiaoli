// 会话权限运行时、规范路径围栏、审批门控与 pi SDK 权限扩展
// 参考 DeepSeek Harness 的双旋钮（sandbox_mode + approval_policy）、fail-closed 单次审批模型

import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type {
	ApprovalOutcome,
	ApprovalPolicy,
	PendingApprovalPayload,
	PermissionPreset,
	RuntimePermissionConfig,
	SandboxMode,
} from '../../protocol/protocol.ts'
import { summarizeValue } from '../shared.ts'
import { isStrictlyWider, validateEscalationArgs } from './escalation.ts'
import { resolveSandboxBackend, type SandboxBackendMode } from './sandbox.ts'

/** 默认权限配置：工作区读写 + 越界/敏感操作弹窗审批 */
export const DEFAULT_PERMISSION_CONFIG: RuntimePermissionConfig = {
	preset: 'workspace-write',
	sandbox_mode: 'workspace-write',
	approval_policy: 'ask',
}

/** 审批挂起超时（默认 10 分钟），超时按 unavailable 自动拒绝，防止永久占住 worker 槽位 */
export const DEFAULT_APPROVAL_TIMEOUT_MS = 10 * 60_000

const VALID_SANDBOX_MODES: readonly SandboxMode[] = ['read-only', 'workspace-write', 'danger-full-access']
const VALID_APPROVAL_POLICIES: readonly ApprovalPolicy[] = ['ask', 'never']
const VALID_PRESETS: readonly PermissionPreset[] = ['read-only', 'workspace-write', 'danger-full-access']

/** 只读内置工具集合，任何权限模式下均免审放行 */
const READ_ONLY_BUILTIN_TOOLS = new Set(['read', 'grep', 'find', 'ls'])

/** 归一化运行时权限配置，非法或缺失字段安全回退默认值 */
export function normalizePermissionConfig(raw?: Partial<RuntimePermissionConfig> | null): RuntimePermissionConfig {
	if (!raw) {
		return { ...DEFAULT_PERMISSION_CONFIG }
	}
	const sandboxMode = VALID_SANDBOX_MODES.includes(raw.sandbox_mode as SandboxMode)
		? (raw.sandbox_mode as SandboxMode)
		: DEFAULT_PERMISSION_CONFIG.sandbox_mode
	const approvalPolicy = VALID_APPROVAL_POLICIES.includes(raw.approval_policy as ApprovalPolicy)
		? (raw.approval_policy as ApprovalPolicy)
		: DEFAULT_PERMISSION_CONFIG.approval_policy
	const preset = VALID_PRESETS.includes(raw.preset as PermissionPreset)
		? (raw.preset as PermissionPreset)
		: DEFAULT_PERMISSION_CONFIG.preset
	return {
		preset,
		sandbox_mode: sandboxMode,
		approval_policy: approvalPolicy,
	}
}

/**
 * 解析目标路径的规范真实路径。
 * 沿父目录向上找到最近已存在的祖先节点做 realpathSync，再把尚未创建的子路径段拼回，
 * 防止通过软链接或 `../` 逃逸工作区边界。
 */
export function resolveCanonicalPath(targetPath: string): string {
	let current = resolve(targetPath)
	const suffix: string[] = []

	while (!existsSync(current)) {
		const parent = dirname(current)
		if (parent === current) {
			return resolve(targetPath)
		}
		const name = relative(parent, current)
		if (name) {
			suffix.unshift(name)
		}
		current = parent
	}

	let canonicalBase: string
	try {
		canonicalBase = realpathSync(current)
	} catch {
		canonicalBase = resolve(current)
	}

	return suffix.length > 0 ? resolve(join(canonicalBase, ...suffix)) : canonicalBase
}

function isPathInside(target: string, root: string): boolean {
	if (process.platform === 'win32') {
		const lowerTarget = target.toLowerCase()
		const lowerRoot = root.toLowerCase()
		return lowerTarget === lowerRoot || lowerTarget.startsWith(lowerRoot.endsWith(sep) ? lowerRoot : lowerRoot + sep)
	}
	return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep)
}

export type WorkspaceWriteCheck = {
	allowed: boolean;
	displayPath: string;
	reason?: string;
};

/** 校验 `write` / `edit` 的目标路径是否落在当前工作区且不触及受保护的扩展目录 */
export function checkWorkspaceWritePath(cwd: string, rawPath: string): WorkspaceWriteCheck {
	const trimmed = rawPath.trim()
	if (!trimmed) {
		return { allowed: false, displayPath: rawPath, reason: '缺少有效的目标文件路径' }
	}

	const absoluteTarget = resolve(cwd, trimmed)
	const canonicalTarget = resolveCanonicalPath(absoluteTarget)
	const canonicalCwd = resolveCanonicalPath(cwd)

	if (!isPathInside(canonicalTarget, canonicalCwd)) {
		return {
			allowed: false,
			displayPath: trimmed,
			reason: `目标路径超出当前工作区范围: ${trimmed}`,
		}
	}

	const protectedExtensionsDir = resolve(join(canonicalCwd, '.pi', 'extensions'))
	if (isPathInside(canonicalTarget, protectedExtensionsDir)) {
		return {
			allowed: false,
			displayPath: trimmed,
			reason: `不允许未经授权修改 .pi/extensions 目录: ${trimmed}`,
		}
	}

	return { allowed: true, displayPath: trimmed }
}

/** 根据当前权限旋钮与沙箱后端生成注入到 system prompt section 的策略说明 */
export function renderPermissionPolicyPrompt(
	config: RuntimePermissionConfig,
	cwd: string,
	sandboxBackend: SandboxBackendMode = 'disabled',
): string {
	const modeText =
		config.sandbox_mode === 'read-only'
			? `Current session permission mode: read-only. File modifications (write/edit) and shell commands (bash) are restricted in the workspace (${JSON.stringify(cwd)}).`
			: config.sandbox_mode === 'workspace-write'
				? `Current session permission mode: workspace-write. File modifications inside the workspace (${JSON.stringify(cwd)}) are allowed automatically (excluding .pi/extensions). Writes outside the workspace require approval.`
				: `Current session permission mode: danger-full-access. Tool-level file and command confirmation checks are disabled; OS account isolation remains active.`

	const sandboxText =
		sandboxBackend === 'bwrap'
			? 'Shell commands run inside a Bubblewrap (bwrap) OS sandbox enforcing this mode.'
			: ''

	const approvalText =
		config.approval_policy === 'never'
			? 'Approval prompts are disabled (never): any action requiring approval is denied automatically — do not request sandbox_permissions.'
			: sandboxBackend === 'bwrap'
				? 'Approval prompts are enabled (ask): when a wider mode is required, pass sandbox_permissions ("workspace-write" or "danger-full-access") together with a concise justification to request one-shot approval.'
				: 'Approval prompts are enabled (ask): operations requiring approval pause for one-shot user confirmation.'

	const guidance =
		'If a tool call returns [sandbox-denied], stop retrying that blocked action and explain the situation clearly to the user.'

	return [modeText, sandboxText, approvalText, guidance].filter(Boolean).join(' ')
}

/** 生成统一的 `[sandbox-denied]` 工具拦截原因文案 */
export function formatApprovalDenialReason(toolName: string, outcome: ApprovalOutcome): string {
	switch (outcome) {
		case 'rejected':
			return `[sandbox-denied] 用户拒绝了工具 "${toolName}" 的本次执行请求（或当前策略禁止审批）。请停止重试该操作并向用户说明。`
		case 'cancelled':
			return `[sandbox-denied] 工具 "${toolName}" 的审批请求已取消，本次未执行。`
		case 'unavailable':
			return `[sandbox-denied] 工具 "${toolName}" 需要人工审批，但审批通道不可用或已超时，本次按默认拒绝处理。`
		case 'allowed-once':
			return ''
	}
}

export type ApprovalRequestInput = {
	callId: string;
	toolName: string;
	argsSummary: unknown;
	targetMode?: SandboxMode;
	reason: string;
	signal?: AbortSignal;
};

type PendingApprovalEntry = {
	callId: string;
	resolve: (outcome: ApprovalOutcome) => void;
	timer: NodeJS.Timeout;
	onAbort?: () => void;
	signal?: AbortSignal;
	settled: boolean;
};

export type PermissionRuntimeOptions = {
	cwd: string;
	initialConfig?: Partial<RuntimePermissionConfig>;
	approvalTimeoutMs?: number;
	sandboxBackend?: SandboxBackendMode;
	emitEvent: (kind: 'approval_requested' | 'approval_resolved', payload: unknown) => void;
};

/**
 * 单个会话进程内的权限状态与审批门控。
 * - `approval_policy === 'never'` 时确定性返回 `'rejected'`，绝不发送挂起事件。
 * - 并行工具调用可能同时发起多个审批，因此使用 `Map<approvalId, entry>` 管理。
 */
export class PermissionRuntime {
	private readonly cwd: string
	private readonly approvalTimeoutMs: number
	private readonly sandboxBackend: SandboxBackendMode
	private readonly emitEvent: (kind: 'approval_requested' | 'approval_resolved', payload: unknown) => void
	private config: RuntimePermissionConfig
	private readonly pending = new Map<string, PendingApprovalEntry>()
	/** 单次审批获准的临时提权模式（按 toolCallId 隔离，调用结束即清除） */
	private readonly callModeGrants = new Map<string, SandboxMode>()

	constructor(options: PermissionRuntimeOptions) {
		this.cwd = options.cwd
		this.config = normalizePermissionConfig(options.initialConfig)
		this.approvalTimeoutMs = options.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS
		this.sandboxBackend = options.sandboxBackend ?? resolveSandboxBackend()
		this.emitEvent = options.emitEvent
	}

	getSandboxBackend(): SandboxBackendMode {
		return this.sandboxBackend
	}

	grantCallMode(toolCallId: string, mode: SandboxMode): void {
		this.callModeGrants.set(toolCallId, mode)
	}

	getCallMode(toolCallId: string): SandboxMode | undefined {
		return this.callModeGrants.get(toolCallId)
	}

	clearCallMode(toolCallId: string): void {
		this.callModeGrants.delete(toolCallId)
	}

	getConfig(): RuntimePermissionConfig {
		return { ...this.config }
	}

	setConfig(next: Partial<RuntimePermissionConfig>): RuntimePermissionConfig {
		this.config = normalizePermissionConfig(next)
		if (this.config.approval_policy === 'never' && this.pending.size > 0) {
			this.cancelAll('rejected')
		}
		return this.getConfig()
	}

	getCwd(): string {
		return this.cwd
	}

	get pendingCount(): number {
		return this.pending.size
	}

	/** 发起一次单次审批请求；无 UI、策略为 never、超时或取消均 fail-closed */
	requestApproval(input: ApprovalRequestInput): Promise<ApprovalOutcome> {
		if (input.signal?.aborted) {
			return Promise.resolve('cancelled')
		}
		if (this.config.approval_policy === 'never') {
			return Promise.resolve('rejected')
		}

		const approvalId = randomUUID()
		const nowMs = Date.now()
		const payload: PendingApprovalPayload = {
			approval_id: approvalId,
			call_id: input.callId,
			tool_name: input.toolName,
			args_summary: input.argsSummary,
			...(input.targetMode ? { target_mode: input.targetMode } : {}),
			reason: input.reason,
			created_at: new Date(nowMs).toISOString(),
			expires_at: new Date(nowMs + this.approvalTimeoutMs).toISOString(),
		}

		return new Promise<ApprovalOutcome>((resolvePromise) => {
			const entry: PendingApprovalEntry = {
				callId: input.callId,
				resolve: resolvePromise,
				timer: setTimeout(() => {
					this.settle(approvalId, 'unavailable')
				}, this.approvalTimeoutMs),
				signal: input.signal,
				settled: false,
			}
			entry.timer.unref()

			if (input.signal) {
				const onAbort = () => {
					this.settle(approvalId, 'cancelled')
				}
				entry.onAbort = onAbort
				input.signal.addEventListener('abort', onAbort, { once: true })
			}

			this.pending.set(approvalId, entry)
			this.emitEvent('approval_requested', payload)
		})
	}

	/** 响应一条挂起审批；不存在或已结束返回 false */
	resolveApproval(approvalId: string, outcome: 'allowed-once' | 'rejected'): boolean {
		return this.settle(approvalId, outcome)
	}

	/** 取消所有挂起中的审批（用于 abort / shutdown / 切换为 never 策略） */
	cancelAll(outcome: 'cancelled' | 'unavailable' | 'rejected' = 'cancelled'): void {
		for (const approvalId of [...this.pending.keys()]) {
			this.settle(approvalId, outcome)
		}
		this.callModeGrants.clear()
	}

	private settle(approvalId: string, outcome: ApprovalOutcome): boolean {
		const entry = this.pending.get(approvalId)
		if (!entry || entry.settled) {
			return false
		}
		entry.settled = true
		this.pending.delete(approvalId)
		clearTimeout(entry.timer)
		if (entry.signal && entry.onAbort) {
			entry.signal.removeEventListener('abort', entry.onAbort)
		}
		this.emitEvent('approval_resolved', {
			approval_id: approvalId,
			call_id: entry.callId,
			outcome,
		})
		entry.resolve(outcome)
		return true
	}
}

/**
 * 构建小荔内置的 pi SDK 权限扩展。
 * - `before_agent_start`：动态写入 `permission_policy` prompt section
 * - `tool_call`：按当前 `sandbox_mode` 与 `approval_policy` 放行、路径围栏检查或挂起等待审批
 */
export function createPermissionExtension(runtime: PermissionRuntime, cwd: string): ExtensionFactory {
	return (pi) => {
		pi.on('before_agent_start', (event) => {
			event.systemPromptOptions.sections['permission_policy'] = renderPermissionPolicyPrompt(
				runtime.getConfig(),
				cwd,
				runtime.getSandboxBackend(),
			)
		})

		pi.on('tool_result', (event) => {
			runtime.clearCallMode(event.toolCallId)
		})

		pi.on('tool_call', async (event, ctx) => {
			const cfg = runtime.getConfig()
			const isEscalatableTool =
				event.toolName === 'bash' || event.toolName === 'write' || event.toolName === 'edit'

			// 1. 优先校验显式传入的成对提权参数 sandbox_permissions + justification
			if (isEscalatableTool) {
				const rawInput = event.input as Record<string, unknown>
				const validated = validateEscalationArgs(rawInput.sandbox_permissions, rawInput.justification)
				if (!validated.ok) {
					return { block: true, reason: validated.error }
				}
				if (validated.value !== null) {
					const { requestedMode, justification } = validated.value
					if (!isStrictlyWider(cfg.sandbox_mode, requestedMode)) {
						// 请求等于或窄于当前生效模式：无需弹窗，也不降级当前模式
						return undefined
					}
					const argsSummary =
						event.toolName === 'bash'
							? { command: summarizeValue(rawInput.command) }
							: { path: typeof rawInput.path === 'string' ? rawInput.path : '' }
					const outcome = await runtime.requestApproval({
						callId: event.toolCallId,
						toolName: event.toolName,
						argsSummary,
						targetMode: requestedMode,
						reason: justification,
						signal: ctx.signal,
					})
					if (outcome === 'allowed-once') {
						runtime.grantCallMode(event.toolCallId, requestedMode)
						return undefined
					}
					return {
						block: true,
						reason: formatApprovalDenialReason(event.toolName, outcome),
					}
				}
			}

			if (cfg.sandbox_mode === 'danger-full-access') {
				return undefined
			}

			if (READ_ONLY_BUILTIN_TOOLS.has(event.toolName)) {
				return undefined
			}

			let targetMode: SandboxMode | undefined
			let reason: string | null = null
			let argsSummary: unknown = summarizeValue(event.input)

			if (event.toolName === 'write' || event.toolName === 'edit') {
				const rawPath = typeof event.input.path === 'string' ? event.input.path : ''
				argsSummary = { path: rawPath }
				if (cfg.sandbox_mode === 'read-only') {
					targetMode = 'workspace-write'
					reason = `当前会话处于只读模式，尝试修改文件: ${rawPath || '(未指定路径)'}`
				} else {
					const check = checkWorkspaceWritePath(cwd, rawPath)
					if (check.allowed) {
						return undefined
					}
					targetMode = 'danger-full-access'
					reason = check.reason ?? `目标路径需要审批: ${rawPath}`
				}
			} else if (event.toolName === 'bash') {
				// Linux bwrap 后端下：read-only 与 workspace-write 均直接进 OS 沙箱执行不弹窗
				if (runtime.getSandboxBackend() === 'bwrap') {
					return undefined
				}
				const command = (event.input as { command?: unknown }).command
				argsSummary = { command: summarizeValue(command) }
				if (cfg.sandbox_mode === 'read-only') {
					targetMode = 'workspace-write'
					reason = '当前会话处于只读模式，执行 Shell 命令需要你的确认'
				} else {
					return undefined
				}
			} else {
				const toolInfo = pi.getAllTools().find((t) => t.name === event.toolName)
				const annotations = toolInfo?.annotations
				if (cfg.sandbox_mode === 'read-only') {
					if (annotations?.readOnlyHint === true) {
						return undefined
					}
					targetMode = 'workspace-write'
					reason = `当前会话处于只读模式，调用工具 "${event.toolName}" 需要你的确认`
				} else if (annotations?.destructiveHint || annotations?.openWorldHint) {
					targetMode = 'danger-full-access'
					reason = `调用潜在高危或外部访问工具 "${event.toolName}" 需要你的确认`
				} else {
					return undefined
				}
			}

			const outcome = await runtime.requestApproval({
				callId: event.toolCallId,
				toolName: event.toolName,
				argsSummary,
				targetMode,
				reason,
				signal: ctx.signal,
			})

			if (outcome === 'allowed-once') {
				if (targetMode) {
					runtime.grantCallMode(event.toolCallId, targetMode)
				}
				return undefined
			}
			return {
				block: true,
				reason: formatApprovalDenialReason(event.toolName, outcome),
			}
		})
	}
}
