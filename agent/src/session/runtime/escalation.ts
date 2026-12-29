// 按次权限提权参数校验与 schema 扩展（参考 DeepSeek Harness dsh-sandbox/escalation.ts）
import type { SandboxMode } from '../../protocol/protocol.ts'

/** 可通过按次审批提权申请的目标模式（read-only 是下界，无需提权至 read-only） */
export const ESCALATION_TARGETS = ['workspace-write', 'danger-full-access'] as const

export type EscalationTarget = (typeof ESCALATION_TARGETS)[number]

/** 严格更宽的提权方向表：仅允许从较窄模式申请更宽模式 */
export const WIDER_MODES: Readonly<Record<SandboxMode, readonly SandboxMode[]>> = {
	'read-only': ['workspace-write', 'danger-full-access'],
	'workspace-write': ['danger-full-access'],
	'danger-full-access': [],
}

export type EscalationArgs = {
	requestedMode: EscalationTarget;
	justification: string;
}

export type EscalationValidationResult =
	| { ok: true; value: EscalationArgs | null }
	| { ok: false; error: string }

/**
 * 校验成对提权参数 `sandbox_permissions` 与 `justification`：
 * - 二者皆省略：返回 `{ ok: true, value: null }`
 * - 仅传其一、理由为空、或目标不在 `ESCALATION_TARGETS` 内：拒绝并返回明确提示
 */
export function validateEscalationArgs(
	sandboxPermissions: unknown,
	justification: unknown,
): EscalationValidationResult {
	if (sandboxPermissions === undefined && justification === undefined) {
		return { ok: true, value: null }
	}
	if (sandboxPermissions !== undefined && justification === undefined) {
		return {
			ok: false,
			error: '[sandbox-escalation-invalid] sandbox_permissions requires a non-empty justification.',
		}
	}
	if (justification !== undefined && sandboxPermissions === undefined) {
		return {
			ok: false,
			error: '[sandbox-escalation-invalid] justification is only valid together with sandbox_permissions.',
		}
	}
	if (typeof sandboxPermissions !== 'string' || !(ESCALATION_TARGETS as readonly string[]).includes(sandboxPermissions)) {
		return {
			ok: false,
			error: `[sandbox-escalation-invalid] sandbox_permissions must be one of: ${ESCALATION_TARGETS.join(', ')}.`,
		}
	}
	if (typeof justification !== 'string' || justification.trim().length === 0) {
		return {
			ok: false,
			error: '[sandbox-escalation-invalid] justification must be a non-empty sentence explaining why escalation is needed.',
		}
	}
	return {
		ok: true,
		value: {
			requestedMode: sandboxPermissions as EscalationTarget,
			justification: justification.trim(),
		},
	}
}

/** 判断目标模式是否严格宽于当前生效模式 */
export function isStrictlyWider(effectiveMode: SandboxMode, requestedMode: SandboxMode): boolean {
	return WIDER_MODES[effectiveMode].includes(requestedMode)
}

/** 浅拷贝扩展工具 JSON/TypeBox Schema，追加可选的 `sandbox_permissions` 与 `justification` 字段 */
export function extendParametersWithEscalation<TSchema extends Record<string, unknown>>(schema: TSchema): TSchema {
	const existingProps =
		typeof schema.properties === 'object' && schema.properties !== null
			? (schema.properties as Record<string, unknown>)
			: {}

	return {
		...schema,
		properties: {
			...existingProps,
			sandbox_permissions: {
				type: 'string',
				enum: [...ESCALATION_TARGETS],
				description:
					'Optional one-shot sandbox escalation target for this call only ("workspace-write" or "danger-full-access"). Must be paired with justification.',
			},
			justification: {
				type: 'string',
				description:
					'Required one-sentence reason shown to the user when requesting sandbox_permissions.',
			},
		},
	}
}

/** 剥离模型传入的按次提权元字段，避免传递给底层工具实现 */
export function stripEscalationArgs<T extends Record<string, unknown>>(
	args: T,
): Omit<T, 'sandbox_permissions' | 'justification'> {
	const copy: Record<string, unknown> = { ...args }
	delete copy.sandbox_permissions
	delete copy.justification
	return copy as Omit<T, 'sandbox_permissions' | 'justification'>
}
