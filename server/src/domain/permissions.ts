import type {
	ApprovalDecision,
	ApprovalPolicy,
	EffectivePermissionPreset,
	PermissionPreset,
	RuntimePermissionConfig,
	SandboxMode
} from '../protocol/protocol.ts'
import type { SessionRow } from '../store/schema.ts'

export const DEFAULT_PERMISSION_PRESET: PermissionPreset = 'workspace-write'

export const PERMISSION_PRESET_SPECS: Readonly<
	Record<PermissionPreset, { sandboxMode: SandboxMode; approvalPolicy: ApprovalPolicy }>
> = {
	'read-only': {
		sandboxMode: 'read-only',
		approvalPolicy: 'ask'
	},
	'workspace-write': {
		sandboxMode: 'workspace-write',
		approvalPolicy: 'ask'
	},
	'danger-full-access': {
		sandboxMode: 'danger-full-access',
		approvalPolicy: 'never'
	}
}

const VALID_PRESETS: readonly PermissionPreset[] = [
	'read-only',
	'workspace-write',
	'danger-full-access'
]

const VALID_SANDBOX_MODES: readonly SandboxMode[] = [
	'read-only',
	'workspace-write',
	'danger-full-access'
]

const VALID_APPROVAL_POLICIES: readonly ApprovalPolicy[] = ['ask', 'never']

function normalizePreset(raw: string): PermissionPreset {
	return VALID_PRESETS.includes(raw as PermissionPreset)
		? (raw as PermissionPreset)
		: DEFAULT_PERMISSION_PRESET
}

function normalizeSandboxMode(raw: string): SandboxMode {
	return VALID_SANDBOX_MODES.includes(raw as SandboxMode)
		? (raw as SandboxMode)
		: PERMISSION_PRESET_SPECS[DEFAULT_PERMISSION_PRESET].sandboxMode
}

function normalizeApprovalPolicy(raw: string): ApprovalPolicy {
	return VALID_APPROVAL_POLICIES.includes(raw as ApprovalPolicy)
		? (raw as ApprovalPolicy)
		: PERMISSION_PRESET_SPECS[DEFAULT_PERMISSION_PRESET].approvalPolicy
}

/** 将命名预设展开为底层双旋钮配置（`sandbox_mode` + `approval_policy`） */
export function resolvePermissionPreset(preset: PermissionPreset): RuntimePermissionConfig {
	const spec = PERMISSION_PRESET_SPECS[preset]
	return {
		preset,
		sandbox_mode: spec.sandboxMode,
		approval_policy: spec.approvalPolicy
	}
}

/**
 * 推导当前会话对外展示的有效预设：
 * 1. 若记录的 `storedPreset` 对应的旋钮组合仍与当前一致，优先保留用户意图；
 * 2. 否则按标准预设表顺序寻找首个匹配项；
 * 3. 若均不匹配，派生只读状态 `'custom'`。
 */
export function deriveEffectivePermissionPreset(
	storedPreset: string,
	sandboxMode: SandboxMode,
	approvalPolicy: ApprovalPolicy
): EffectivePermissionPreset {
	if (VALID_PRESETS.includes(storedPreset as PermissionPreset)) {
		const spec = PERMISSION_PRESET_SPECS[storedPreset as PermissionPreset]
		if (spec.sandboxMode === sandboxMode && spec.approvalPolicy === approvalPolicy) {
			return storedPreset as PermissionPreset
		}
	}
	for (const preset of VALID_PRESETS) {
		const spec = PERMISSION_PRESET_SPECS[preset]
		if (spec.sandboxMode === sandboxMode && spec.approvalPolicy === approvalPolicy) {
			return preset
		}
	}
	return 'custom'
}

export type ExtractedSessionPermission = {
	permissionPreset: PermissionPreset
	sandboxMode: SandboxMode
	approvalPolicy: ApprovalPolicy
	effectivePermissionPreset: EffectivePermissionPreset
	runtimeConfig: RuntimePermissionConfig
	cacheKey: string
}

/** 从数据库 `sessions` 行提取标准化权限视图、下发给 Worker 的运行时配置及防漂移缓存键 */
export function extractSessionPermission(
	row: Pick<SessionRow, 'permission_preset' | 'sandbox_mode' | 'approval_policy'>
): ExtractedSessionPermission {
	const permissionPreset = normalizePreset(row.permission_preset)
	const sandboxMode = normalizeSandboxMode(row.sandbox_mode)
	const approvalPolicy = normalizeApprovalPolicy(row.approval_policy)
	const effectivePermissionPreset = deriveEffectivePermissionPreset(
		permissionPreset,
		sandboxMode,
		approvalPolicy
	)
	const runtimeConfig: RuntimePermissionConfig = {
		preset: permissionPreset,
		sandbox_mode: sandboxMode,
		approval_policy: approvalPolicy
	}
	return {
		permissionPreset,
		sandboxMode,
		approvalPolicy,
		effectivePermissionPreset,
		runtimeConfig,
		cacheKey: `${permissionPreset}:${sandboxMode}:${approvalPolicy}`
	}
}

/** 将 HTTP 层审批决策映射为 Worker 协议结果 */
export function mapApprovalDecision(decision: ApprovalDecision): 'allowed-once' | 'rejected' {
	return decision === 'allow_once' ? 'allowed-once' : 'rejected'
}
