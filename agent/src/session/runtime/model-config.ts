// 运行时模型注册与切换辅助模块
//
// 关键约束：pi SDK 的 ModelRuntime.registerProvider 在传入 models 数组时会整组替换该 provider
// 下的模型列表，因此这里按 provider 累积已注册模型，避免切换同 provider 下不同模型时互相覆盖。

import type { ModelRuntime, ProviderModelConfig } from '@earendil-works/pi-coding-agent'
import type { RuntimeModelConfig, RuntimePermissionConfig, ThinkingLevel } from '../../protocol/protocol.ts'

type ProviderChatModelConfig = Extract<ProviderModelConfig, { type?: 'chat' }>
type RegisteredApi = NonNullable<ProviderChatModelConfig['api']>
type ModelRuntimeTarget = NonNullable<ReturnType<ModelRuntime['getModel']>>

/** init 帧里携带的配置，字段对应 docs/design.md §8.3.2 */
export type InitConfig = {
	cwd: string;
	agent_dir: string;
	session_dir: string;
	session_file: string | null;
	/** 结构化运行时模型配置（优先使用） */
	model_config?: RuntimeModelConfig;
	/** 结构化运行时权限配置 */
	permission_config?: RuntimePermissionConfig;
	/** 模型 provider id；缺省时用 settings 里的默认模型 */
	provider?: string;
	/** 模型 id；缺省时用 settings 里的默认模型 */
	model?: string;
	/** 协议类型，如 anthropic-messages / openai-completions */
	api?: string;
	/** 可选自定义 API 地址 */
	base_url?: string;
	/** 思考级别 */
	thinking_level?: ThinkingLevel;
	/** 最大输出 token 上限（可选覆盖） */
	max_tokens?: number;
	/** 模型密钥；只在内存里，不落盘 */
	api_key?: string;
};

/** 进程内存态的 provider -> model 定义索引 */
export type ModelRegistryState = {
	modelsByProvider: Map<string, Map<string, ProviderChatModelConfig>>;
};

/** 创建空的运行时模型注册表状态 */
export function createModelRegistryState(): ModelRegistryState {
	return {
		modelsByProvider: new Map(),
	}
}

/** 从 init 配置中提取运行时模型参数；优先使用结构化 model_config，否则回退扁平字段 */
export function extractInitModelConfig(config: InitConfig): RuntimeModelConfig | null {
	if (config.model_config && config.model_config.provider && config.model_config.model) {
		return config.model_config
	}
	if (config.provider && config.model) {
		return {
			provider: config.provider,
			model: config.model,
			...(config.api ? { api: config.api } : {}),
			...(config.base_url ? { base_url: config.base_url } : {}),
			...(config.api_key ? { api_key: config.api_key } : {}),
			...(config.max_tokens ? { max_tokens: config.max_tokens } : {}),
			...(config.thinking_level ? { thinking_level: config.thinking_level } : {}),
		}
	}
	return null
}

function normalizePositiveInt(value: number | undefined): number | undefined {
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
		return undefined
	}
	return Math.floor(value)
}

function inferReasoning(modelId: string): boolean {
	const lower = modelId.toLowerCase()
	return (
		lower.includes('reasoner') ||
		lower.includes('r1') ||
		lower.includes('deepseek-flash') ||
		lower.includes('deepseek-v4')
	)
}

function resolveCompat(
	spec: RuntimeModelConfig,
	existing: ModelRuntimeTarget | undefined,
	effectiveApi: string,
	reasoning: boolean,
): ProviderChatModelConfig['compat'] {
	// 优先级：显式 spec.compat > 已注册模型现有 compat > DeepSeek OpenAI 兼容默认配置
	if (spec.compat !== undefined) {
		return spec.compat
	}
	if (existing?.compat !== undefined) {
		return existing.compat
	}
	if (effectiveApi === 'openai-completions' && spec.provider === 'deepseek') {
		return {
			supportsStore: false,
			maxTokensField: 'max_tokens',
			thinkingFormat: 'deepseek',
			requiresReasoningContentOnAssistantMessages: reasoning,
		}
	}
	return undefined
}

function buildModelDefinition(
	providerId: string,
	modelId: string,
	spec: RuntimeModelConfig,
	existing: ModelRuntimeTarget | undefined,
): { modelDef: ProviderChatModelConfig; effectiveApi: RegisteredApi; effectiveBaseUrl: string | undefined } {
	const explicitMaxTokens = normalizePositiveInt(spec.max_tokens)
	const explicitContextWindow = normalizePositiveInt(spec.context_window)
	const effectiveApi = (spec.api ?? existing?.api ?? 'openai-completions') as RegisteredApi
	const effectiveBaseUrl =
		spec.base_url ??
		existing?.baseUrl ??
		(providerId === 'deepseek' ? 'https://api.deepseek.com' : undefined)

	const reasoning = spec.reasoning ?? existing?.reasoning ?? inferReasoning(modelId)
	const compat = resolveCompat(spec, existing, effectiveApi, reasoning)

	const modelDef: ProviderChatModelConfig = {
		id: modelId,
		name: spec.display_name?.trim() || existing?.name || modelId,
		api: effectiveApi,
		...(effectiveBaseUrl ? { baseUrl: effectiveBaseUrl } : {}),
		reasoning,
		input: [...(spec.input?.length ? spec.input : (existing?.input ?? ['text']))],
		cost: spec.cost ?? existing?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: explicitContextWindow ?? existing?.contextWindow ?? 128_000,
		maxTokens: explicitMaxTokens ?? existing?.maxTokens ?? 8_192,
		...(compat ? { compat } : {}),
	}

	return { modelDef, effectiveApi, effectiveBaseUrl }
}

/** 根据模型是否支持推理，归一化实际生效的思考级别 */
export function resolveEffectiveThinkingLevel(
	spec: RuntimeModelConfig,
	reasoning: boolean,
): ThinkingLevel | undefined {
	if (!reasoning) {
		return 'off'
	}
	return spec.thinking_level
}

/**
 * 解析并在内存 ModelRuntime 中注册运行时模型，同时注入内存级 API Key（绝不落盘）。
 */
export async function resolveAndRegisterModel(
	modelRuntime: ModelRuntime,
	state: ModelRegistryState,
	spec: RuntimeModelConfig,
): Promise<ModelRuntimeTarget> {
	const providerId = spec.provider.trim()
	const modelId = spec.model.trim()
	if (!providerId || !modelId) {
		throw new Error('runtime model config requires non-empty provider and model')
	}

	const existing = modelRuntime.getModel(providerId, modelId)
	const { modelDef, effectiveApi, effectiveBaseUrl } = buildModelDefinition(providerId, modelId, spec, existing)

	// registerProvider 会整组替换该 provider 的 models 列表，必须先累积到 modelsByProvider 再全量提交
	let providerModels = state.modelsByProvider.get(providerId)
	if (!providerModels) {
		providerModels = new Map()
		state.modelsByProvider.set(providerId, providerModels)
	}
	providerModels.set(modelId, modelDef)

	modelRuntime.registerProvider(providerId, {
		...(effectiveBaseUrl ? { baseUrl: effectiveBaseUrl } : {}),
		api: effectiveApi,
		...(spec.headers && Object.keys(spec.headers).length > 0 ? { headers: spec.headers } : {}),
		models: [...providerModels.values()],
	})

	// 运行时密钥优先于磁盘 auth.json，且仅保存在当前会话进程内存中
	if (spec.api_key && spec.api_key.length > 0) {
		await modelRuntime.setRuntimeApiKey(providerId, spec.api_key)
	}

	const resolved = modelRuntime.getModel(providerId, modelId)
	if (!resolved) {
		throw new Error(`failed to resolve model after registration: ${providerId}/${modelId}`)
	}
	return resolved
}
