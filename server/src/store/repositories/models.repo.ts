import type {DbExecutor} from '../db.ts'
import type {
	ModelPatch,
	ModelProviderPatch,
	ModelProviderRow,
	ModelRow,
	NewModel,
	NewModelProvider,
} from '../schema.ts'

export type ModelWithProviderRow = {
	id: string,
	provider_id: string,
	model_id: string,
	display_name: string,
	description: string | null,
	api: string | null,
	reasoning: number,
	default_thinking: string | null,
	context_window: number,
	max_tokens: number,
	input_modalities_json: unknown,
	cost_json: unknown,
	compat_json: unknown,
	is_default: number,
	enabled: number,
	sort_order: number,
	created_at: Date,
	updated_at: Date,
	provider_code: string,
	provider_name: string,
	provider_api: string,
	provider_base_url: string | null,
	provider_api_key_enc: Buffer | null,
	provider_headers_json: unknown,
	provider_enabled: number,
	provider_sort_order: number,
}

function selectModelsWithProviderQuery(db: DbExecutor) {
	return db
		.selectFrom('models as m')
		.innerJoin('model_providers as p', 'p.id', 'm.provider_id')
		.select([
			'm.id',
			'm.provider_id',
			'm.model_id',
			'm.display_name',
			'm.description',
			'm.api',
			'm.reasoning',
			'm.default_thinking',
			'm.context_window',
			'm.max_tokens',
			'm.input_modalities_json',
			'm.cost_json',
			'm.compat_json',
			'm.is_default',
			'm.enabled',
			'm.sort_order',
			'm.created_at',
			'm.updated_at',
			'p.code as provider_code',
			'p.name as provider_name',
			'p.api as provider_api',
			'p.base_url as provider_base_url',
			'p.api_key_enc as provider_api_key_enc',
			'p.headers_json as provider_headers_json',
			'p.enabled as provider_enabled',
			'p.sort_order as provider_sort_order',
		])
}

export function parseJsonField<T>(raw: unknown): T | null {
	if (raw === null || raw === undefined) {
		return null
	}
	if (typeof raw === 'string') {
		try {
			return JSON.parse(raw) as T
		} catch {
			return null
		}
	}
	return raw as T
}

export function listProviders(db: DbExecutor): Promise<ModelProviderRow[]> {
	return db
		.selectFrom('model_providers')
		.selectAll()
		.orderBy('sort_order', 'asc')
		.orderBy('name', 'asc')
		.execute()
}

export function findProviderById(db: DbExecutor, id: string): Promise<ModelProviderRow | undefined> {
	return db
		.selectFrom('model_providers')
		.selectAll()
		.where('id', '=', id)
		.executeTakeFirst()
}

export function findProviderByCode(db: DbExecutor, code: string): Promise<ModelProviderRow | undefined> {
	return db
		.selectFrom('model_providers')
		.selectAll()
		.where('code', '=', code)
		.executeTakeFirst()
}

export async function createProvider(db: DbExecutor, row: NewModelProvider): Promise<void> {
	await db.insertInto('model_providers').values(row).execute()
}

export async function updateProvider(db: DbExecutor, id: string, patch: ModelProviderPatch): Promise<void> {
	await db
		.updateTable('model_providers')
		.set({ ...patch, updated_at: new Date() })
		.where('id', '=', id)
		.execute()
}

export async function deleteProvider(db: DbExecutor, id: string): Promise<void> {
	await db.deleteFrom('model_providers').where('id', '=', id).execute()
}

export async function countModelsByProvider(db: DbExecutor, providerId: string): Promise<number> {
	const row = await db
		.selectFrom('models')
		.select((eb) => eb.fn.countAll<number | string>().as('cnt'))
		.where('provider_id', '=', providerId)
		.executeTakeFirst()
	return Number(row?.cnt ?? 0)
}

export function listModelsWithProvider(
	db: DbExecutor,
	options?: { enabledOnly?: boolean },
): Promise<ModelWithProviderRow[]> {
	let query = selectModelsWithProviderQuery(db)
	if (options?.enabledOnly) {
		query = query.where('m.enabled', '=', 1).where('p.enabled', '=', 1)
	}
	return query
		.orderBy('p.sort_order', 'asc')
		.orderBy('m.sort_order', 'asc')
		.orderBy('m.display_name', 'asc')
		.execute()
}

export function findModelWithProviderById(
	db: DbExecutor,
	id: string,
): Promise<ModelWithProviderRow | undefined> {
	return selectModelsWithProviderQuery(db)
		.where('m.id', '=', id)
		.executeTakeFirst()
}

export function findModelById(db: DbExecutor, id: string): Promise<ModelRow | undefined> {
	return db
		.selectFrom('models')
		.selectAll()
		.where('id', '=', id)
		.executeTakeFirst()
}

export function findModelByProviderAndModelId(
	db: DbExecutor,
	providerId: string,
	modelId: string,
): Promise<ModelRow | undefined> {
	return db
		.selectFrom('models')
		.selectAll()
		.where('provider_id', '=', providerId)
		.where('model_id', '=', modelId)
		.executeTakeFirst()
}

export async function findDefaultEnabledModelWithProvider(
	db: DbExecutor,
): Promise<ModelWithProviderRow | undefined> {
	const explicit = await selectModelsWithProviderQuery(db)
		.where('m.enabled', '=', 1)
		.where('p.enabled', '=', 1)
		.where('m.is_default', '=', 1)
		.orderBy('p.sort_order', 'asc')
		.orderBy('m.sort_order', 'asc')
		.executeTakeFirst()

	if (explicit) {
		return explicit
	}

	return selectModelsWithProviderQuery(db)
		.where('m.enabled', '=', 1)
		.where('p.enabled', '=', 1)
		.orderBy('p.sort_order', 'asc')
		.orderBy('m.sort_order', 'asc')
		.orderBy('m.display_name', 'asc')
		.executeTakeFirst()
}

export async function createModel(db: DbExecutor, row: NewModel): Promise<void> {
	await db.insertInto('models').values(row).execute()
}

export async function updateModel(db: DbExecutor, id: string, patch: ModelPatch): Promise<void> {
	await db
		.updateTable('models')
		.set({ ...patch, updated_at: new Date() })
		.where('id', '=', id)
		.execute()
}

export async function clearDefaultModels(db: DbExecutor): Promise<void> {
	await db
		.updateTable('models')
		.set({ is_default: 0, updated_at: new Date() })
		.where('is_default', '=', 1)
		.execute()
}

export async function deleteModel(db: DbExecutor, id: string): Promise<void> {
	await db.deleteFrom('models').where('id', '=', id).execute()
}
