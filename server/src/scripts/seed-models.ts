import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { loadConfig } from '../config.ts'
import { initIdGenerator } from '../lib/id.ts'
import { ModelService, type ThinkingLevel } from '../domain/models.service.ts'
import type { ModelCompatConfig, ModelCostConfig } from '../protocol/protocol.ts'
import { createDb } from '../store/db.ts'
import { findModelByProviderAndModelId, findProviderByCode } from '../store/repositories/models.repo.ts'

type SeedModelEntry = {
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

type SeedProviderEntry = {
	code: string,
	name: string,
	api?: string,
	baseUrl?: string | null,
	apiKey?: string | null,
	apiKeyEnv?: string,
	headers?: Record<string, string> | null,
	enabled?: boolean,
	sortOrder?: number,
	models: SeedModelEntry[],
}

type SeedFile = {
	providers: SeedProviderEntry[],
}

const HELP_TEXT = `Usage: npm --prefix server run seed-models -- [options]

Idempotently seed model providers and models into MySQL.

Options:
  --file <path>    JSON file describing providers and models
  -h, --help       Show this help message

Without --file, seeds a default provider/model from environment variables:
  XIAOLI_MODEL_PROVIDER  (default: deepseek)
  XIAOLI_MODEL_ID        (default: deepseek-flash)
  XIAOLI_MODEL_API       (default: anthropic-messages)
  XIAOLI_MODEL_BASE_URL  (default: https://api.deepseek.com/anthropic)
  XIAOLI_MODEL_API_KEY   (fallback: DEEPSEEK_API_KEY)
`

function buildDefaultSeed(): SeedFile {
	const providerCode = (process.env.XIAOLI_MODEL_PROVIDER ?? 'deepseek').trim().toLowerCase()
	const modelId = (process.env.XIAOLI_MODEL_ID ?? 'deepseek-flash').trim()
	const api = (process.env.XIAOLI_MODEL_API ?? 'anthropic-messages').trim()
	const baseUrl = (process.env.XIAOLI_MODEL_BASE_URL ?? 'https://api.deepseek.com/anthropic').trim()
	const apiKey = process.env.XIAOLI_MODEL_API_KEY ?? process.env.DEEPSEEK_API_KEY ?? null
	const maxTokensRaw = process.env.XIAOLI_MODEL_MAX_TOKENS
	const maxTokens =
		maxTokensRaw && Number.isFinite(Number(maxTokensRaw)) && Number(maxTokensRaw) > 0
			? Math.floor(Number(maxTokensRaw))
			: 65_536

	return {
		providers: [
			{
				code: providerCode,
				name: providerCode === 'deepseek' ? 'DeepSeek' : providerCode,
				api,
				baseUrl,
				apiKey,
				enabled: true,
				sortOrder: 10,
				models: [
					{
						modelId,
						displayName: modelId,
						reasoning: true,
						defaultThinking: 'medium',
						contextWindow: 128_000,
						maxTokens,
						inputModalities: ['text'],
						isDefault: true,
						enabled: true,
						sortOrder: 10
					}
				]
			}
		]
	}
}

async function main(): Promise<void> {
	const { values } = parseArgs({
		options: {
			file: { type: 'string' },
			help: { type: 'boolean', short: 'h' }
		},
		strict: true,
		allowPositionals: false
	})

	if (values.help) {
		console.log(HELP_TEXT)
		return
	}

	const seed: SeedFile = values.file
		? (JSON.parse(await readFile(values.file, 'utf8')) as SeedFile)
		: buildDefaultSeed()

	if (!Array.isArray(seed.providers)) {
		throw new Error('seed file must contain a "providers" array')
	}

	const config = loadConfig()
	initIdGenerator(config.nodeId)
	const db = createDb(config.databaseUrl, 2)
	const modelsService = new ModelService(db, config.masterKey)

	try {
		for (const p of seed.providers) {
			const code = p.code.trim().toLowerCase()
			const resolvedApiKey =
				p.apiKey !== undefined
					? p.apiKey
					: p.apiKeyEnv
						? (process.env[p.apiKeyEnv] ?? undefined)
						: undefined

			const existingProvider = await findProviderByCode(db, code)
			const provider = existingProvider
				? await modelsService.updateAdminProvider(existingProvider.id, {
					name: p.name,
					api: p.api,
					baseUrl: p.baseUrl,
					...(resolvedApiKey !== undefined ? { apiKey: resolvedApiKey } : {}),
					headers: p.headers,
					enabled: p.enabled,
					sortOrder: p.sortOrder
				})
				: await modelsService.createAdminProvider({
					code,
					name: p.name,
					api: p.api,
					baseUrl: p.baseUrl,
					apiKey: resolvedApiKey ?? null,
					headers: p.headers,
					enabled: p.enabled,
					sortOrder: p.sortOrder
				})

			console.log(
				`[seed-models] ${existingProvider ? 'updated' : 'created'} provider ${provider.code} (hasApiKey=${provider.hasApiKey})`
			)

			for (const m of p.models) {
				const existingModel = await findModelByProviderAndModelId(db, provider.id, m.modelId)
				const model = existingModel
					? await modelsService.updateAdminModel(existingModel.id, {
						displayName: m.displayName,
						description: m.description,
						api: m.api,
						reasoning: m.reasoning,
						defaultThinking: m.defaultThinking,
						contextWindow: m.contextWindow,
						maxTokens: m.maxTokens,
						inputModalities: m.inputModalities,
						cost: m.cost,
						compat: m.compat,
						isDefault: m.isDefault,
						enabled: m.enabled,
						sortOrder: m.sortOrder
					})
					: await modelsService.createAdminModel({
						providerId: provider.id,
						modelId: m.modelId,
						displayName: m.displayName,
						description: m.description,
						api: m.api,
						reasoning: m.reasoning,
						defaultThinking: m.defaultThinking,
						contextWindow: m.contextWindow,
						maxTokens: m.maxTokens,
						inputModalities: m.inputModalities,
						cost: m.cost,
						compat: m.compat,
						isDefault: m.isDefault,
						enabled: m.enabled,
						sortOrder: m.sortOrder
					})

				console.log(
					`[seed-models]   ${existingModel ? 'updated' : 'created'} model ${provider.code}/${model.modelId} (default=${model.isDefault})`
				)
			}
		}
	} finally {
		await db.destroy()
	}
}

main().catch((err) => {
	console.error('[seed-models] failed:', err instanceof Error ? err.message : err)
	process.exit(1)
})
