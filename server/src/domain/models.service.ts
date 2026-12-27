import { decryptSecret, encryptSecret } from '../lib/crypto.ts'
import { Errors } from '../lib/errors.ts'
import { uuidv7 } from '../lib/id.ts'
import type { ModelCompatConfig, ModelCostConfig, RuntimeModelConfig, ThinkingLevel } from '../protocol/protocol.ts'
import { type AppDb, withTransaction } from '../store/db.ts'
import {
	clearDefaultModels,
	countModelsByProvider,
	createModel,
	createProvider,
	deleteModel,
	deleteProvider,
	findDefaultEnabledModelWithProvider,
	findModelById,
	findModelByProviderAndModelId,
	findModelWithProviderById,
	findProviderByCode,
	findProviderById,
	listModelsWithProvider,
	listProviders,
	type ModelWithProviderRow,
	parseJsonField,
	updateModel,
	updateProvider
} from '../store/repositories/models.repo.ts'
import type { ModelProviderRow } from '../store/schema.ts'

export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type { ThinkingLevel }

const PROVIDER_CODE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/

export type PublicModelView = {
	id: string,
	providerCode: string,
	providerName: string,
	modelId: string,
	displayName: string,
	description: string | null,
	reasoning: boolean,
	defaultThinking: ThinkingLevel | null,
	contextWindow: number,
	maxTokens: number,
	inputModalities: ('text' | 'image')[],
	isDefault: boolean,
	sortOrder: number,
}

export type AdminProviderView = {
	id: string,
	code: string,
	name: string,
	api: string,
	baseUrl: string | null,
	hasApiKey: boolean,
	headers: Record<string, string> | null,
	enabled: boolean,
	sortOrder: number,
	createdAt: string,
	updatedAt: string,
}

export type AdminModelView = {
	id: string,
	providerId: string,
	providerCode: string,
	providerName: string,
	modelId: string,
	displayName: string,
	description: string | null,
	api: string | null,
	reasoning: boolean,
	defaultThinking: ThinkingLevel | null,
	contextWindow: number,
	maxTokens: number,
	inputModalities: ('text' | 'image')[],
	cost: ModelCostConfig | null,
	compat: ModelCompatConfig | null,
	isDefault: boolean,
	enabled: boolean,
	sortOrder: number,
	createdAt: string,
	updatedAt: string,
}

export type ResolvedSessionModel = {
	modelId: string,
	snapshot: string,
	thinking: ThinkingLevel | null,
	cacheKey: string,
	runtimeConfig: RuntimeModelConfig,
}

export type CreateProviderInput = {
	code: string,
	name: string,
	api?: string,
	baseUrl?: string | null,
	apiKey?: string | null,
	headers?: Record<string, string> | null,
	enabled?: boolean,
	sortOrder?: number,
}

export type UpdateProviderInput = {
	name?: string,
	api?: string,
	baseUrl?: string | null,
	apiKey?: string | null,
	headers?: Record<string, string> | null,
	enabled?: boolean,
	sortOrder?: number,
}

export type CreateModelInput = {
	providerId: string,
	modelId: string,
	displayName: string,
	description?: string | null,
	api?: string | null,
	reasoning?: boolean,
	defaultThinking?: ThinkingLevel | null,
	contextWindow?: number,
	maxTokens?: number,
	inputModalities?: ('text' | 'image')[],
	cost?: ModelCostConfig | null,
	compat?: ModelCompatConfig | null,
	isDefault?: boolean,
	enabled?: boolean,
	sortOrder?: number,
}

export type UpdateModelInput = {
	displayName?: string,
	description?: string | null,
	api?: string | null,
	reasoning?: boolean,
	defaultThinking?: ThinkingLevel | null,
	contextWindow?: number,
	maxTokens?: number,
	inputModalities?: ('text' | 'image')[],
	cost?: ModelCostConfig | null,
	compat?: ModelCompatConfig | null,
	isDefault?: boolean,
	enabled?: boolean,
	sortOrder?: number,
}

function isThinkingLevel(value: string | null | undefined): value is ThinkingLevel {
	return typeof value === 'string' && (THINKING_LEVELS as readonly string[]).includes(value)
}

function parseInputModalities(raw: unknown): ('text' | 'image')[] {
	const parsed = parseJsonField<unknown>(raw)
	if (!Array.isArray(parsed) || parsed.length === 0) {
		return ['text']
	}
	const filtered = parsed.filter((item): item is 'text' | 'image' => item === 'text' || item === 'image')
	return filtered.length > 0 ? filtered : ['text']
}

function toPublicModelView(row: ModelWithProviderRow): PublicModelView {
	const defaultThinking = isThinkingLevel(row.default_thinking) ? row.default_thinking : null
	return {
		id: row.id,
		providerCode: row.provider_code,
		providerName: row.provider_name,
		modelId: row.model_id,
		displayName: row.display_name,
		description: row.description,
		reasoning: row.reasoning === 1,
		defaultThinking: row.reasoning === 1 ? defaultThinking : null,
		contextWindow: row.context_window,
		maxTokens: row.max_tokens,
		inputModalities: parseInputModalities(row.input_modalities_json),
		isDefault: row.is_default === 1,
		sortOrder: row.sort_order
	}
}

function toAdminProviderView(row: ModelProviderRow): AdminProviderView {
	return {
		id: row.id,
		code: row.code,
		name: row.name,
		api: row.api,
		baseUrl: row.base_url,
		hasApiKey: row.api_key_enc !== null && row.api_key_enc.length > 0,
		headers: parseJsonField<Record<string, string>>(row.headers_json),
		enabled: row.enabled === 1,
		sortOrder: row.sort_order,
		createdAt: row.created_at.toISOString(),
		updatedAt: row.updated_at.toISOString()
	}
}

function toAdminModelView(row: ModelWithProviderRow): AdminModelView {
	const defaultThinking = isThinkingLevel(row.default_thinking) ? row.default_thinking : null
	return {
		id: row.id,
		providerId: row.provider_id,
		providerCode: row.provider_code,
		providerName: row.provider_name,
		modelId: row.model_id,
		displayName: row.display_name,
		description: row.description,
		api: row.api,
		reasoning: row.reasoning === 1,
		defaultThinking,
		contextWindow: row.context_window,
		maxTokens: row.max_tokens,
		inputModalities: parseInputModalities(row.input_modalities_json),
		cost: parseJsonField<ModelCostConfig>(row.cost_json),
		compat: parseJsonField<ModelCompatConfig>(row.compat_json),
		isDefault: row.is_default === 1,
		enabled: row.enabled === 1,
		sortOrder: row.sort_order,
		createdAt: row.created_at.toISOString(),
		updatedAt: row.updated_at.toISOString()
	}
}

function normalizeEffectiveThinking(
	row: ModelWithProviderRow,
	requested?: string | null
): ThinkingLevel | null {
	if (row.reasoning !== 1) {
		return null
	}
	if (isThinkingLevel(requested)) {
		return requested
	}
	if (isThinkingLevel(row.default_thinking)) {
		return row.default_thinking
	}
	return 'medium'
}

export class ModelService {
	private readonly db: AppDb
	private readonly masterKey: Buffer

	constructor(db: AppDb, masterKey: Buffer) {
		this.db = db
		this.masterKey = masterKey
	}

	async listAvailableModels(): Promise<PublicModelView[]> {
		const rows = await listModelsWithProvider(this.db, { enabledOnly: true })
		return rows.map(toPublicModelView)
	}

	async resolveExplicitModel(
		modelId: string,
		thinking?: ThinkingLevel | string | null
	): Promise<ResolvedSessionModel> {
		const row = await findModelWithProviderById(this.db, modelId)
		if (!row || row.enabled !== 1 || row.provider_enabled !== 1) {
			throw Errors.unprocessable('所选模型不存在或已停用，请切换其他可用模型')
		}
		return this.buildResolvedModel(row, thinking)
	}

	async resolveForSessionCreate(
		modelId?: string,
		thinking?: ThinkingLevel | null
	): Promise<ResolvedSessionModel | null> {
		if (modelId) {
			return this.resolveExplicitModel(modelId, thinking)
		}
		const defaultRow = await findDefaultEnabledModelWithProvider(this.db)
		if (!defaultRow) {
			return null
		}
		return this.buildResolvedModel(defaultRow, thinking)
	}

	async resolveForSessionRun(
		modelId: string | null,
		thinking: string | null
	): Promise<ResolvedSessionModel | null> {
		if (modelId) {
			return this.resolveExplicitModel(modelId, thinking)
		}
		const defaultRow = await findDefaultEnabledModelWithProvider(this.db)
		if (!defaultRow) {
			return null
		}
		return this.buildResolvedModel(defaultRow, thinking)
	}

	// ---- Admin Providers CRUD ----

	async listAdminProviders(): Promise<AdminProviderView[]> {
		const rows = await listProviders(this.db)
		return rows.map(toAdminProviderView)
	}

	async createAdminProvider(input: CreateProviderInput): Promise<AdminProviderView> {
		const code = input.code.trim().toLowerCase()
		if (!PROVIDER_CODE_PATTERN.test(code)) {
			throw Errors.badRequest('provider code 仅支持小写字母、数字、中划线和下划线，且以字母或数字开头')
		}
		const name = input.name.trim()
		if (!name) {
			throw Errors.badRequest('provider name 不能为空')
		}
		const existing = await findProviderByCode(this.db, code)
		if (existing) {
			throw Errors.conflict(`provider code 已存在: ${code}`)
		}

		const now = new Date()
		const apiKeyEnc =
			input.apiKey && input.apiKey.trim().length > 0
				? encryptSecret(input.apiKey.trim(), this.masterKey)
				: null

		const id = uuidv7()
		await createProvider(this.db, {
			id,
			code,
			name,
			api: input.api?.trim() || 'openai-completions',
			base_url: input.baseUrl?.trim() || null,
			api_key_enc: apiKeyEnc,
			headers_json: input.headers ? JSON.stringify(input.headers) : null,
			enabled: input.enabled === false ? 0 : 1,
			sort_order: input.sortOrder ?? 0,
			created_at: now,
			updated_at: now
		})

		const created = await findProviderById(this.db, id)
		return toAdminProviderView(created!)
	}

	async updateAdminProvider(id: string, input: UpdateProviderInput): Promise<AdminProviderView> {
		const existing = await findProviderById(this.db, id)
		if (!existing) {
			throw Errors.notFound('Provider not found')
		}

		const patch: Parameters<typeof updateProvider>[2] = {}
		if (input.name !== undefined) {
			const trimmed = input.name.trim()
			if (!trimmed) {
				throw Errors.badRequest('provider name 不能为空')
			}
			patch.name = trimmed
		}
		if (input.api !== undefined) {
			patch.api = input.api.trim() || 'openai-completions'
		}
		if (input.baseUrl !== undefined) {
			patch.base_url = input.baseUrl?.trim() || null
		}
		if (input.apiKey !== undefined) {
			if (input.apiKey === null || input.apiKey.trim() === '') {
				patch.api_key_enc = null
			} else {
				patch.api_key_enc = encryptSecret(input.apiKey.trim(), this.masterKey)
			}
		}
		if (input.headers !== undefined) {
			patch.headers_json = input.headers ? JSON.stringify(input.headers) : null
		}
		if (input.enabled !== undefined) {
			patch.enabled = input.enabled ? 1 : 0
		}
		if (input.sortOrder !== undefined) {
			patch.sort_order = input.sortOrder
		}

		await updateProvider(this.db, id, patch)
		const updated = await findProviderById(this.db, id)
		return toAdminProviderView(updated!)
	}

	async deleteAdminProvider(id: string): Promise<void> {
		const existing = await findProviderById(this.db, id)
		if (!existing) {
			throw Errors.notFound('Provider not found')
		}
		const count = await countModelsByProvider(this.db, id)
		if (count > 0) {
			throw Errors.conflict('该 Provider 下仍有关联模型，请先删除关联模型')
		}
		await deleteProvider(this.db, id)
	}

	// ---- Admin Models CRUD ----

	async listAdminModels(): Promise<AdminModelView[]> {
		const rows = await listModelsWithProvider(this.db)
		return rows.map(toAdminModelView)
	}

	async createAdminModel(input: CreateModelInput): Promise<AdminModelView> {
		const provider = await findProviderById(this.db, input.providerId)
		if (!provider) {
			throw Errors.badRequest('关联的 Provider 不存在')
		}
		const modelId = input.modelId.trim()
		const displayName = input.displayName.trim()
		if (!modelId || !displayName) {
			throw Errors.badRequest('modelId 与 displayName 不能为空')
		}

		const duplicate = await findModelByProviderAndModelId(this.db, provider.id, modelId)
		if (duplicate) {
			throw Errors.conflict(`模型已存在: ${provider.code}/${modelId}`)
		}

		const id = uuidv7()
		const now = new Date()
		const reasoning = input.reasoning ? 1 : 0

		await withTransaction(this.db, async (trx) => {
			if (input.isDefault) {
				await clearDefaultModels(trx)
			}
			await createModel(trx, {
				id,
				provider_id: provider.id,
				model_id: modelId,
				display_name: displayName,
				description: input.description?.trim() || null,
				api: input.api?.trim() || null,
				reasoning,
				default_thinking: reasoning === 1 ? (input.defaultThinking ?? 'medium') : null,
				context_window: input.contextWindow ?? 128_000,
				max_tokens: input.maxTokens ?? 8_192,
				input_modalities_json: JSON.stringify(input.inputModalities?.length ? input.inputModalities : ['text']),
				cost_json: input.cost ? JSON.stringify(input.cost) : null,
				compat_json: input.compat ? JSON.stringify(input.compat) : null,
				is_default: input.isDefault ? 1 : 0,
				enabled: input.enabled === false ? 0 : 1,
				sort_order: input.sortOrder ?? 0,
				created_at: now,
				updated_at: now
			})
		})

		const created = await findModelWithProviderById(this.db, id)
		return toAdminModelView(created!)
	}

	async updateAdminModel(id: string, input: UpdateModelInput): Promise<AdminModelView> {
		const existing = await findModelById(this.db, id)
		if (!existing) {
			throw Errors.notFound('Model not found')
		}

		const patch: Parameters<typeof updateModel>[2] = {}
		if (input.displayName !== undefined) {
			const trimmed = input.displayName.trim()
			if (!trimmed) {
				throw Errors.badRequest('displayName 不能为空')
			}
			patch.display_name = trimmed
		}
		if (input.description !== undefined) {
			patch.description = input.description?.trim() || null
		}
		if (input.api !== undefined) {
			patch.api = input.api?.trim() || null
		}
		const nextReasoning = input.reasoning !== undefined ? (input.reasoning ? 1 : 0) : existing.reasoning
		if (input.reasoning !== undefined) {
			patch.reasoning = nextReasoning
			if (nextReasoning === 0) {
				patch.default_thinking = null
			}
		}
		if (input.defaultThinking !== undefined) {
			patch.default_thinking = nextReasoning === 1 ? input.defaultThinking : null
		}
		if (input.contextWindow !== undefined) {
			patch.context_window = input.contextWindow
		}
		if (input.maxTokens !== undefined) {
			patch.max_tokens = input.maxTokens
		}
		if (input.inputModalities !== undefined) {
			patch.input_modalities_json = JSON.stringify(input.inputModalities.length ? input.inputModalities : ['text'])
		}
		if (input.cost !== undefined) {
			patch.cost_json = input.cost ? JSON.stringify(input.cost) : null
		}
		if (input.compat !== undefined) {
			patch.compat_json = input.compat ? JSON.stringify(input.compat) : null
		}
		if (input.isDefault !== undefined) {
			patch.is_default = input.isDefault ? 1 : 0
		}
		if (input.enabled !== undefined) {
			patch.enabled = input.enabled ? 1 : 0
		}
		if (input.sortOrder !== undefined) {
			patch.sort_order = input.sortOrder
		}

		await withTransaction(this.db, async (trx) => {
			if (input.isDefault === true) {
				await clearDefaultModels(trx)
			}
			await updateModel(trx, id, patch)
		})

		const updated = await findModelWithProviderById(this.db, id)
		return toAdminModelView(updated!)
	}

	async deleteAdminModel(id: string): Promise<void> {
		const existing = await findModelById(this.db, id)
		if (!existing) {
			throw Errors.notFound('Model not found')
		}
		await deleteModel(this.db, id)
	}

	private buildResolvedModel(
		row: ModelWithProviderRow,
		requestedThinking?: string | null
	): ResolvedSessionModel {
		const effectiveThinking = normalizeEffectiveThinking(row, requestedThinking)
		const apiKey =
			row.provider_api_key_enc && row.provider_api_key_enc.length > 0
				? decryptSecret(row.provider_api_key_enc, this.masterKey)
				: undefined
		const headers = parseJsonField<Record<string, string>>(row.provider_headers_json) ?? undefined
		const cost = parseJsonField<ModelCostConfig>(row.cost_json) ?? undefined
		const compat = parseJsonField<ModelCompatConfig>(row.compat_json) ?? undefined
		const api = row.api ?? row.provider_api
		const inputModalities = parseInputModalities(row.input_modalities_json)

		const runtimeConfig: RuntimeModelConfig = {
			provider: row.provider_code,
			model: row.model_id,
			display_name: row.display_name,
			api,
			...(row.provider_base_url ? { base_url: row.provider_base_url } : {}),
			...(apiKey ? { api_key: apiKey } : {}),
			...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
			reasoning: row.reasoning === 1,
			context_window: row.context_window,
			max_tokens: row.max_tokens,
			input: inputModalities,
			...(cost ? { cost } : {}),
			...(compat ? { compat } : {}),
			...(effectiveThinking ? { thinking_level: effectiveThinking } : {})
		}

		return {
			modelId: row.id,
			snapshot: `${row.provider_code}/${row.model_id}`,
			thinking: effectiveThinking,
			cacheKey: `${row.id}:${effectiveThinking ?? ''}`,
			runtimeConfig
		}
	}
}
