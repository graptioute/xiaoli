import { Type } from '@fastify/type-provider-typebox'
import { extractSessionPermission } from '../../domain/permissions.ts'
import { formatEventSse, formatSse } from '../../worker/sse/sse-hub.ts'
import type { AppInstance, RouteContext } from '../context.ts'
import { getAuth, requireAuth } from '../hooks/guards.ts'
import { ok, okList } from '../response.ts'

const IdParams = Type.Object({ id: Type.String({ minLength: 1 }) })
const ApprovalParams = Type.Object({
	id: Type.String({ minLength: 1 }),
	approvalId: Type.String({ minLength: 1, maxLength: 64 })
})

const PermissionPresetSchema = Type.Union([
	Type.Literal('read-only'),
	Type.Literal('workspace-write'),
	Type.Literal('danger-full-access')
])

const ThinkingLevelSchema = Type.Union([
	Type.Literal('off'),
	Type.Literal('minimal'),
	Type.Literal('low'),
	Type.Literal('medium'),
	Type.Literal('high'),
	Type.Literal('xhigh'),
	Type.Literal('max')
])

const CreateSessionBody = Type.Object({
	title: Type.Optional(Type.String({ maxLength: 255 })),
	modelId: Type.Optional(Type.String({ minLength: 1, maxLength: 36 })),
	thinking: Type.Optional(Type.Union([ThinkingLevelSchema, Type.Null()])),
	permissionPreset: Type.Optional(PermissionPresetSchema)
})

const UpdateSessionModelBody = Type.Object({
	modelId: Type.String({ minLength: 1, maxLength: 36 }),
	thinking: Type.Optional(Type.Union([ThinkingLevelSchema, Type.Null()]))
})

const UpdateSessionPermissionBody = Type.Object({
	preset: PermissionPresetSchema
})

const RespondApprovalBody = Type.Object({
	decision: Type.Union([Type.Literal('allow_once'), Type.Literal('reject')])
})

const ListSessionsQuery = Type.Object({
	archived: Type.Optional(
		Type.Union([Type.Literal('exclude'), Type.Literal('include'), Type.Literal('only')])
	)
})

const UpdateSessionBody = Type.Object(
	{
		title: Type.Optional(Type.String({ minLength: 1, maxLength: 255 })),
		pinned: Type.Optional(Type.Boolean()),
		archived: Type.Optional(Type.Boolean())
	},
	{ minProperties: 1 }
)

const ListMessagesQuery = Type.Object({
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
	before: Type.Optional(Type.String({ minLength: 1, maxLength: 128 }))
})

const SendMessageBody = Type.Object({
	text: Type.Optional(Type.String({ maxLength: 64 * 1024 })),
	attachmentIds: Type.Optional(
		Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 10 })
	),
	behavior: Type.Optional(
		Type.Union([Type.Literal('new'), Type.Literal('steer'), Type.Literal('follow_up')])
	),
	clientMessageId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 }))
})

const SessionEventsQuery = Type.Object({
	after_seq: Type.Optional(Type.Integer({ minimum: 0 })),
	epoch: Type.Optional(Type.String({ minLength: 1, maxLength: 128 }))
})

export async function registerSessionRoutes(
	app: AppInstance,
	{ sessionsService, workerManager }: RouteContext
): Promise<void> {
	if (!sessionsService || !workerManager) {
		return
	}

	app.get(
		'/api/workspaces/:id/sessions',
		{ preHandler: [requireAuth], schema: { params: IdParams, querystring: ListSessionsQuery } },
		async (request) => {
			const sessions = await sessionsService.list(getAuth(request).userId, request.params.id, {
				archived: request.query.archived
			})
			return okList(sessions)
		}
	)

	app.post(
		'/api/workspaces/:id/sessions',
		{ preHandler: [requireAuth], schema: { params: IdParams, body: CreateSessionBody } },
		async (request, reply) => {
			const session = await sessionsService.create(
				getAuth(request).userId,
				request.params.id,
				request.body
			)
			return reply.code(201).send(ok(session))
		}
	)

	app.get(
		'/api/sessions/:id',
		{ preHandler: [requireAuth], schema: { params: IdParams } },
		async (request) => {
			const session = await sessionsService.getDetail(getAuth(request).userId, request.params.id)
			return ok(session)
		}
	)

	app.patch(
		'/api/sessions/:id',
		{ preHandler: [requireAuth], schema: { params: IdParams, body: UpdateSessionBody } },
		async (request) => {
			const session = await sessionsService.updateFlags(
				getAuth(request).userId,
				request.params.id,
				request.body
			)
			return ok(session)
		}
	)

	app.patch(
		'/api/sessions/:id/model',
		{ preHandler: [requireAuth], schema: { params: IdParams, body: UpdateSessionModelBody } },
		async (request) => {
			const session = await sessionsService.updateModel(
				getAuth(request).userId,
				request.params.id,
				request.body
			)
			return ok(session)
		}
	)

	app.patch(
		'/api/sessions/:id/permission',
		{ preHandler: [requireAuth], schema: { params: IdParams, body: UpdateSessionPermissionBody } },
		async (request) => {
			const session = await sessionsService.updatePermission(
				getAuth(request).userId,
				request.params.id,
				request.body.preset
			)
			return ok(session)
		}
	)

	app.post(
		'/api/sessions/:id/approvals/:approvalId',
		{ preHandler: [requireAuth], schema: { params: ApprovalParams, body: RespondApprovalBody } },
		async (request, reply) => {
			await sessionsService.respondApproval(
				getAuth(request).userId,
				request.params.id,
				request.params.approvalId,
				request.body.decision
			)
			return reply.code(202).send(ok(null))
		}
	)

	app.get(
		'/api/sessions/:id/messages',
		{ preHandler: [requireAuth], schema: { params: IdParams, querystring: ListMessagesQuery } },
		async (request) => {
			const page = await sessionsService.getMessages(
				getAuth(request).userId,
				request.params.id,
				request.query
			)
			return ok({
				items: page.messages,
				hasMore: page.hasMore,
				nextBefore: page.nextBefore
			})
		}
	)

	app.post(
		'/api/sessions/:id/messages',
		{ preHandler: [requireAuth], schema: { params: IdParams, body: SendMessageBody } },
		async (request, reply) => {
			const result = await sessionsService.sendMessage(
				getAuth(request).userId,
				request.params.id,
				request.body
			)
			return reply.code(202).send(ok(result))
		}
	)

	app.post(
		'/api/sessions/:id/abort',
		{ preHandler: [requireAuth], schema: { params: IdParams } },
		async (request, reply) => {
			await sessionsService.abort(getAuth(request).userId, request.params.id)
			return reply.code(202).send(ok(null))
		}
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
				'X-Accel-Buffering': 'no'
			})

			const unsubscribe = workerManager.sse.subscribeUser(userId, raw)
			request.raw.on('close', unsubscribe)

			raw.write(formatSse('connected', { at: new Date().toISOString() }))
		}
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
				'X-Accel-Buffering': 'no'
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

			const resume = workerManager.getRing(session.id).planResume(lastSeq, request.query.epoch)
			for (const frame of resume.replay) {
				raw.write(formatEventSse(frame))
			}

			const perm = extractSessionPermission(session)
			raw.write(
				formatSse('snapshot', {
					sessionId: session.id,
					status: session.status,
					modelId: session.model_id,
					model: session.model,
					thinking: session.thinking,
					permission: {
						preset: perm.permissionPreset,
						sandboxMode: perm.sandboxMode,
						approvalPolicy: perm.approvalPolicy,
						effectivePreset: perm.effectivePermissionPreset
					},
					pendingApprovals: workerManager.getPendingApprovals(session.id),
					epoch: resume.epoch,
					latestSeq: resume.latestSeq,
					resumed: resume.resumed
				})
			)
		}
	)
}
