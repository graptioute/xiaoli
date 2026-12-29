// 覆盖内置 bash / write / edit 工具定义：
// 1. 扩展可选按次提权参数 sandbox_permissions + justification
// 2. 在 bwrap 沙箱后端下按当次有效模式（含单次提权授权）隔离 bash 执行并注入 [sandbox-denied] 提示
import {
	type BashOperations,
	createBashToolDefinition,
	createEditToolDefinition,
	createWriteToolDefinition,
	type ExtensionToolContext,
	type ToolDefinition
} from '@earendil-works/pi-coding-agent'
import { extendParametersWithEscalation, stripEscalationArgs } from './escalation.ts'
import type { PermissionRuntime } from './permission-runtime.ts'
import {
	type ConfinedMode,
	createBwrapBashOperations,
	formatSandboxDenialHint,
	isLikelySandboxDenial
} from './sandbox.ts'

export type BwrapOpsFactory = (mode: ConfinedMode, cwd: string, maskedDirs: readonly string[]) => BashOperations

export type CreateSandboxedToolsOptions = {
	cwd: string;
	maskedDirs: readonly string[];
	permissionRuntime: PermissionRuntime;
	localBashOps?: BashOperations;
	bwrapOpsFactory?: BwrapOpsFactory;
}

function appendHintToResultContent<T extends { content: Array<{ type: string; text?: string }> }>(
	result: T,
	hint: string
): T {
	const nextContent = result.content.map((item) => ({ ...item }))
	for (let i = nextContent.length - 1; i >= 0; i--) {
		const item = nextContent[i]
		if (item && item.type === 'text' && typeof item.text === 'string') {
			nextContent[i] = { ...item, text: `${item.text}\n\n${hint}` }
			return { ...result, content: nextContent }
		}
	}
	nextContent.push({ type: 'text', text: hint })
	return { ...result, content: nextContent }
}

/** 构造带提权 schema 与 OS 沙箱执行路由的 bash / write / edit 工具定义 */
export function createSandboxedTools(options: CreateSandboxedToolsOptions): ToolDefinition[] {
	const { cwd, maskedDirs, permissionRuntime, localBashOps } = options
	const bwrapOpsFactory: BwrapOpsFactory =
		options.bwrapOpsFactory ??
		((mode, root, dirs) => createBwrapBashOperations({ mode, cwd: root, maskedDirs: dirs }))

	const baseBash = createBashToolDefinition(cwd, localBashOps ? { operations: localBashOps } : undefined)
	const readOnlyBash = createBashToolDefinition(cwd, {
		operations: bwrapOpsFactory('read-only', cwd, maskedDirs)
	})
	const workspaceWriteBash = createBashToolDefinition(cwd, {
		operations: bwrapOpsFactory('workspace-write', cwd, maskedDirs)
	})

	const baseWrite = createWriteToolDefinition(cwd)
	const baseEdit = createEditToolDefinition(cwd)

	const bashTool = {
		...baseBash,
		parameters: extendParametersWithEscalation(baseBash.parameters as unknown as Record<string, unknown>),
		execute: async (
			toolCallId: string,
			params: Record<string, unknown>,
			signal: AbortSignal | undefined,
			onUpdate: Parameters<typeof baseBash.execute>[3],
			ctx: ExtensionToolContext
		) => {
			const config = permissionRuntime.getConfig()
			const effectiveMode = permissionRuntime.getCallMode(toolCallId) ?? config.sandbox_mode
			const cleanParams = stripEscalationArgs(params) as Parameters<typeof baseBash.execute>[1]

			try {
				if (effectiveMode !== 'danger-full-access' && permissionRuntime.getSandboxBackend() === 'bwrap') {
					const confinedTool = effectiveMode === 'read-only' ? readOnlyBash : workspaceWriteBash
					const result = await confinedTool.execute(toolCallId, cleanParams, signal, onUpdate, ctx)
					const structured = (result as { structuredContent?: { exit_code?: number } }).structuredContent
					const exitCode = typeof structured?.exit_code === 'number' ? structured.exit_code : null
					const text = result.content
						.filter((item): item is { type: 'text'; text: string } => item.type === 'text')
						.map((item) => item.text)
						.join('\n')
					if (isLikelySandboxDenial(text, exitCode)) {
						const hint = formatSandboxDenialHint(effectiveMode, config.approval_policy)
						return appendHintToResultContent(result, hint)
					}
					return result
				}
				return await baseBash.execute(toolCallId, cleanParams, signal, onUpdate, ctx)
			} finally {
				permissionRuntime.clearCallMode(toolCallId)
			}
		}
	} as unknown as ToolDefinition

	const writeTool = {
		...baseWrite,
		parameters: extendParametersWithEscalation(baseWrite.parameters as unknown as Record<string, unknown>),
		execute: async (
			toolCallId: string,
			params: Record<string, unknown>,
			signal: AbortSignal | undefined,
			onUpdate: Parameters<typeof baseWrite.execute>[3],
			ctx: ExtensionToolContext
		) => {
			const cleanParams = stripEscalationArgs(params) as Parameters<typeof baseWrite.execute>[1]
			try {
				return await baseWrite.execute(toolCallId, cleanParams, signal, onUpdate, ctx)
			} finally {
				permissionRuntime.clearCallMode(toolCallId)
			}
		}
	} as unknown as ToolDefinition

	const editTool = {
		...baseEdit,
		parameters: extendParametersWithEscalation(baseEdit.parameters as unknown as Record<string, unknown>),
		execute: async (
			toolCallId: string,
			params: Record<string, unknown>,
			signal: AbortSignal | undefined,
			onUpdate: Parameters<typeof baseEdit.execute>[3],
			ctx: ExtensionToolContext
		) => {
			const cleanParams = stripEscalationArgs(params) as Parameters<typeof baseEdit.execute>[1]
			try {
				return await baseEdit.execute(toolCallId, cleanParams, signal, onUpdate, ctx)
			} finally {
				permissionRuntime.clearCallMode(toolCallId)
			}
		}
	} as unknown as ToolDefinition

	return [bashTool, writeTool, editTool]
}
