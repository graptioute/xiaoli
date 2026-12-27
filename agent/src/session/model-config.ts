// 运行时模型注册与切换辅助模块
//
// 关键约束：pi SDK 的 ModelRuntime.registerProvider 在传入 models 数组时会整组替换该 provider
// 下的模型列表，因此这里按 provider 累积已注册模型，避免切换同 provider 下不同模型时互相覆盖。

import type {ModelRuntime, ProviderModelConfig} from '@earendil-works/pi-coding-agent'
import type {RuntimeModelConfig, ThinkingLevel} from '../protocol/protocol.ts'

type ProviderChatModelConfig = Extract<ProviderModelConfig, { type?: 'chat' }>
type RegisteredApi = NonNullable<ProviderChatModelConfig['api']>
type ModelRuntimeTarget = NonNullable<ReturnType<ModelRuntime['getModel']>>

export type ModelRegistryState = {
	modelsByProvider: Map<string, Map<string, ProviderChatModelConfig>>;
};

export function createModelRegistryState(): ModelRegistryState {
	return {
		modelsByProvider: new Map(),
	}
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
