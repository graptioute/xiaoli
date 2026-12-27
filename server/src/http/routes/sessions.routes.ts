import {Type} from '@fastify/type-provider-typebox'
import {formatSse} from '../../worker/sse-hub.ts'
import type {AppInstance, RouteContext} from '../context.ts'
import {getAuth, requireAuth} from '../hooks/guards.ts'

const IdParams = Type.Object({ id: Type.String({ minLength: 1 }) })

const ThinkingLevelSchema = Type.Union([
	Type.Literal('off'),
	Type.Literal('minimal'),
	Type.Literal('low'),
	Type.Literal('medium'),
	Type.Literal('high'),
	Type.Literal('xhigh'),
	Type.Literal('max'),
])

const CreateSessionBody = Type.Object({
	title: Type.Optional(Type.String({ maxLength: 255 })),
	modelId: Type.Optional(Type.String({ minLength: 1, maxLength: 36 })),
	thinking: Type.Optional(Type.Union([ThinkingLevelSchema, Type.Null()])),
})

const UpdateSessionModelBody = Type.Object({
	modelId: Type.String({ minLength: 1, maxLength: 36 }),
	thinking: Type.Optional(Type.Union([ThinkingLevelSchema, Type.Null()])),
})

const ListSessionsQuery = Type.Object({
	archived: Type.Optional(
		Type.Union([Type.Literal('exclude'), Type.Literal('include'), Type.Literal('only')]),
	),
})

const UpdateSessionBody = Type.Object(
	{
		title: Type.Optional(Type.String({ minLength: 1, maxLength: 255 })),
		pinned: Type.Optional(Type.Boolean()),
		archived: Type.Optional(Type.Boolean()),
	},
	{ minProperties: 1 },
)

const ListMessagesQuery = Type.Object({
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
	before: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
})

const SendMessageBody = Type.Object({
	text: Type.String({ minLength: 1, maxLength: 64 * 1024 }),
	behavior: Type.Optional(
		Type.Union([Type.Literal('new'), Type.Literal('steer'), Type.Literal('follow_up')]),
	),
	clientMessageId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
})

const SessionEventsQuery = Type.Object({
	after_seq: Type.Optional(Type.Integer({ minimum: 0 })),
	epoch: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
})

export async function registerSessionRoutes(
	app: AppInstance,
	{ sessionsService, workerManager }: RouteContext,
): Promise<void> {
	if (!sessionsService || !workerManager) {
		return
	}

	app.get(
		'/api/workspaces/:id/sessions',
		{ preHandler: [requireAuth], schema: { params: IdParams, querystring: ListSessionsQuery } },
		async (request) => {
			const sessions = await sessionsService.list(getAuth(request).userId, request.params.id, {
				archived: request.query.archived,
			})
			return { sessions }
		},
	)

	app.post(
		'/api/workspaces/:id/sessions',
		{ preHandler: [requireAuth], schema: { params: IdParams, body: CreateSessionBody } },
		async (request, reply) => {
			const session = await sessionsService.create(
				getAuth(request).userId,
				request.params.id,
				request.body,
			)
			return reply.code(201).send({ session })
		},
	)

	app.get(
		'/api/sessions/:id',
		{ preHandler: [requireAuth], schema: { params: IdParams } },
		async (request) => {
			const session = await sessionsService.getDetail(getAuth(request).userId, request.params.id)
			return { session }
		},
	)

	app.patch(
		'/api/sessions/:id',
		{ preHandler: [requireAuth], schema: { params: IdParams, body: UpdateSessionBody } },
		async (request) => {
			const session = await sessionsService.updateFlags(
				getAuth(request).userId,
				request.params.id,
				request.body,
			)
			return { session }
		},
	)

	app.patch(
		'/api/sessions/:id/model',
		{ preHandler: [requireAuth], schema: { params: IdParams, body: UpdateSessionModelBody } },
		async (request) => {
			const session = await sessionsService.updateModel(
				getAuth(request).userId,
				request.params.id,
				request.body,
			)
			return { session }
		},
	)

	app.get(
		'/api/sessions/:id/messages',
		{ preHandler: [requireAuth], schema: { params: IdParams, querystring: ListMessagesQuery } },
		async (request) => {
			return sessionsService.getMessages(getAuth(request).userId, request.params.id, request.query)
		},
	)

	app.post(
		'/api/sessions/:id/messages',
		{ preHandler: [requireAuth], schema: { params: IdParams, body: SendMessageBody } },
		async (request, reply) => {
			const result = await sessionsService.sendMessage(
				getAuth(request).userId,
				request.params.id,
				request.body,
			)
			return reply.code(202).send(result)
		},
	)

	app.post(
		'/api/sessions/:id/abort',
		{ preHandler: [requireAuth], schema: { params: IdParams } },
		async (request, reply) => {
			await sessionsService.abort(getAuth(request).userId, request.params.id)
			return reply.code(202).send({ ok: true })
		},
	)

	app.get(
		'/api/events',
		{ preHandler: [requireAuth] },
		async (request, reply) => {
			const userId = getAuth(request).userId

			await reply.hijack()
			const raw = reply.raw
			raw.writeHead(200, {
				'Content-Type': 'text/event-stream; charset=utf-8',
				'Cache-Control': 'no-cache, no-transform',
				Connection: 'keep-alive',
				'X-Accel-Buffering': 'no',
			})

			const unsubscribe = workerManager.sse.subscribeUser(userId, raw)
			request.raw.on('close', unsubscribe)

			raw.write(formatSse('connected', { at: new Date().toISOString() }))
		},
	)

	app.get(
		'/api/sessions/:id/events',
		{ preHandler: [requireAuth], schema: { params: IdParams, querystring: SessionEventsQuery } },
		async (request, reply) => {
			const session = await sessionsService.getOwned(getAuth(request).userId, request.params.id)
			workerManager.registerSessionOwner(session.id, session.user_id)

			await reply.hijack()
			const raw = reply.raw
			raw.writeHead(200, {
				'Content-Type': 'text/event-stream; charset=utf-8',
				'Cache-Control': 'no-cache, no-transform',
				Connection: 'keep-alive',
				'X-Accel-Buffering': 'no',
			})

			// 先登记订阅，再做补发/快照，避免窗口期漏事件
			const unsubscribe = workerManager.sse.subscribe(session.id, raw)
			request.raw.on('close', unsubscribe)

			const lastEventIdHeader = request.headers['last-event-id']
			const headerSeq =
				typeof lastEventIdHeader === 'string' && lastEventIdHeader.trim() !== ''
					? Number(lastEventIdHeader)
					: NaN
			const lastSeq =
				Number.isInteger(headerSeq) && headerSeq >= 0
					? headerSeq
					: typeof request.query.after_seq === 'number'
						? request.query.after_seq
						: null

			const ring = workerManager.getRing(session.id)
			const queryEpoch = request.query.epoch
			const epochMatches =
				ring.epoch !== null && (queryEpoch === undefined || queryEpoch === ring.epoch)
			const canResume =
				lastSeq !== null &&
				epochMatches &&
				lastSeq <= ring.latestSeq &&
				ring.has(lastSeq + 1)

			if (canResume) {
				for (const frame of ring.since(lastSeq + 1)) {
					raw.write(
						formatSse(
							frame.kind,
							{
								sessionId: frame.session_id,
								epoch: frame.epoch,
								seq: frame.seq,
								kind: frame.kind,
								payload: frame.payload,
							},
							frame.seq,
						),
					)
				}
			}

			raw.write(
				formatSse('snapshot', {
					sessionId: session.id,
					status: session.status,
					modelId: session.model_id,
					model: session.model,
					thinking: session.thinking,
					epoch: ring.epoch,
					latestSeq: ring.latestSeq,
					resumed: canResume,
				}),
			)
		},
	)
}
