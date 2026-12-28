import { Type } from '@fastify/type-provider-typebox'
import type { AppInstance, RouteContext } from '../context.ts'
import { requireAdmin, requireAuth } from '../hooks/guards.ts'
import { ok, okList } from '../response.ts'

const IdParams = Type.Object({ id: Type.String({ minLength: 1, maxLength: 36 }) })

const ThinkingLevelSchema = Type.Union([
	Type.Literal('off'),
	Type.Literal('minimal'),
	Type.Literal('low'),
	Type.Literal('medium'),
	Type.Literal('high'),
	Type.Literal('xhigh'),
	Type.Literal('max')
])

const InputModalitiesSchema = Type.Array(
	Type.Union([Type.Literal('text'), Type.Literal('image')]),
	{ minItems: 1 }
)

const CostSchema = Type.Object({
	input: Type.Number({ minimum: 0 }),
	output: Type.Number({ minimum: 0 }),
	cacheRead: Type.Number({ minimum: 0 }),
	cacheWrite: Type.Number({ minimum: 0 })
})

const CompatSchema = Type.Object({
	supportsStore: Type.Optional(Type.Boolean()),
	maxTokensField: Type.Optional(
		Type.Union([Type.Literal('max_completion_tokens'), Type.Literal('max_tokens')])
	),
	thinkingFormat: Type.Optional(
		Type.Union([
			Type.Literal('openai'),
			Type.Literal('zai'),
			Type.Literal('qwen'),
			Type.Literal('qwen-chat-template'),
			Type.Literal('deepseek')
		])
	),
	requiresReasoningContentOnAssistantMessages: Type.Optional(Type.Boolean())
})

const HeadersSchema = Type.Record(Type.String(), Type.String())

const CreateProviderBody = Type.Object({
	code: Type.String({ minLength: 1, maxLength: 64 }),
	name: Type.String({ minLength: 1, maxLength: 128 }),
	api: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
	baseUrl: Type.Optional(Type.Union([Type.String({ maxLength: 512 }), Type.Null()])),
	apiKey: Type.Optional(Type.Union([Type.String({ maxLength: 512 }), Type.Null()])),
	headers: Type.Optional(Type.Union([HeadersSchema, Type.Null()])),
	enabled: Type.Optional(Type.Boolean()),
	sortOrder: Type.Optional(Type.Integer())
})

const UpdateProviderBody = Type.Object(
	{
		name: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
		api: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
		baseUrl: Type.Optional(Type.Union([Type.String({ maxLength: 512 }), Type.Null()])),
		apiKey: Type.Optional(Type.Union([Type.String({ maxLength: 512 }), Type.Null()])),
		headers: Type.Optional(Type.Union([HeadersSchema, Type.Null()])),
		enabled: Type.Optional(Type.Boolean()),
		sortOrder: Type.Optional(Type.Integer())
	},
	{ minProperties: 1 }
)

const CreateModelBody = Type.Object({
	providerId: Type.String({ minLength: 1, maxLength: 36 }),
	modelId: Type.String({ minLength: 1, maxLength: 128 }),
	displayName: Type.String({ minLength: 1, maxLength: 128 }),
	description: Type.Optional(Type.Union([Type.String({ maxLength: 512 }), Type.Null()])),
	api: Type.Optional(Type.Union([Type.String({ maxLength: 64 }), Type.Null()])),
	reasoning: Type.Optional(Type.Boolean()),
	defaultThinking: Type.Optional(Type.Union([ThinkingLevelSchema, Type.Null()])),
	contextWindow: Type.Optional(Type.Integer({ minimum: 1024 })),
	maxTokens: Type.Optional(Type.Integer({ minimum: 1 })),
	inputModalities: Type.Optional(InputModalitiesSchema),
	cost: Type.Optional(Type.Union([CostSchema, Type.Null()])),
	compat: Type.Optional(Type.Union([CompatSchema, Type.Null()])),
	isDefault: Type.Optional(Type.Boolean()),
	enabled: Type.Optional(Type.Boolean()),
	sortOrder: Type.Optional(Type.Integer())
})

const UpdateModelBody = Type.Object(
	{
		displayName: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
		description: Type.Optional(Type.Union([Type.String({ maxLength: 512 }), Type.Null()])),
		api: Type.Optional(Type.Union([Type.String({ maxLength: 64 }), Type.Null()])),
		reasoning: Type.Optional(Type.Boolean()),
		defaultThinking: Type.Optional(Type.Union([ThinkingLevelSchema, Type.Null()])),
		contextWindow: Type.Optional(Type.Integer({ minimum: 1024 })),
		maxTokens: Type.Optional(Type.Integer({ minimum: 1 })),
		inputModalities: Type.Optional(InputModalitiesSchema),
		cost: Type.Optional(Type.Union([CostSchema, Type.Null()])),
		compat: Type.Optional(Type.Union([CompatSchema, Type.Null()])),
		isDefault: Type.Optional(Type.Boolean()),
		enabled: Type.Optional(Type.Boolean()),
		sortOrder: Type.Optional(Type.Integer())
	},
	{ minProperties: 1 }
)

export async function registerModelRoutes(
	app: AppInstance,
	{ modelsService }: RouteContext
): Promise<void> {
	if (!modelsService) {
		return
	}

	// 普通用户查询可用模型（严格脱敏，不含 apiKey / baseUrl / headers）
	app.get(
		'/api/models',
		{ preHandler: [requireAuth] },
		async () => {
			const models = await modelsService.listAvailableModels()
			return okList(models)
		}
	)

	// ---- Admin Providers ----

	app.get(
		'/api/admin/providers',
		{ preHandler: [requireAdmin] },
		async () => {
			const providers = await modelsService.listAdminProviders()
			return okList(providers)
		}
	)

	app.post(
		'/api/admin/providers',
		{ preHandler: [requireAdmin], schema: { body: CreateProviderBody } },
		async (request, reply) => {
			const provider = await modelsService.createAdminProvider(request.body)
			return reply.code(201).send(ok(provider))
		}
	)

	app.patch(
		'/api/admin/providers/:id',
		{ preHandler: [requireAdmin], schema: { params: IdParams, body: UpdateProviderBody } },
		async (request) => {
			const provider = await modelsService.updateAdminProvider(request.params.id, request.body)
			return ok(provider)
		}
	)

	app.delete(
		'/api/admin/providers/:id',
		{ preHandler: [requireAdmin], schema: { params: IdParams } },
		async (request) => {
			await modelsService.deleteAdminProvider(request.params.id)
			return ok(null)
		}
	)

	// ---- Admin Models ----

	app.get(
		'/api/admin/models',
		{ preHandler: [requireAdmin] },
		async () => {
			const models = await modelsService.listAdminModels()
			return okList(models)
		}
	)

	app.post(
		'/api/admin/models',
		{ preHandler: [requireAdmin], schema: { body: CreateModelBody } },
		async (request, reply) => {
			const model = await modelsService.createAdminModel(request.body)
			return reply.code(201).send(ok(model))
		}
	)

	app.patch(
		'/api/admin/models/:id',
		{ preHandler: [requireAdmin], schema: { params: IdParams, body: UpdateModelBody } },
		async (request) => {
			const model = await modelsService.updateAdminModel(request.params.id, request.body)
			return ok(model)
		}
	)

	app.delete(
		'/api/admin/models/:id',
		{ preHandler: [requireAdmin], schema: { params: IdParams } },
		async (request) => {
			await modelsService.deleteAdminModel(request.params.id)
			return ok(null)
		}
	)
}
