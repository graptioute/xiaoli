import { Type } from '@fastify/type-provider-typebox'
import type { AppInstance, RouteContext } from '../context.ts'
import { requireAdmin, requireAuth } from '../hooks/guards.ts'
import { ok } from '../response.ts'

const PermissionPresetSchema = Type.Union([
	Type.Literal('read-only'),
	Type.Literal('workspace-write'),
	Type.Literal('danger-full-access')
])

const ApprovalOutcomeSchema = Type.Union([
	Type.Literal('pending'),
	Type.Literal('allowed-once'),
	Type.Literal('rejected'),
	Type.Literal('cancelled'),
	Type.Literal('unavailable')
])

const UpdateGlobalPolicyBody = Type.Object({
	maxPreset: PermissionPresetSchema,
	defaultPreset: PermissionPresetSchema
})

const ListApprovalEventsQuery = Type.Object({
	userId: Type.Optional(Type.String({ minLength: 1, maxLength: 36 })),
	sessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 36 })),
	outcome: Type.Optional(ApprovalOutcomeSchema),
	toolName: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
	offset: Type.Optional(Type.Integer({ minimum: 0 }))
})

export async function registerPermissionRoutes(
	app: AppInstance,
	{ permissionPolicyService }: RouteContext
): Promise<void> {
	if (!permissionPolicyService) {
		return
	}

	app.get('/api/permission-policy', { preHandler: [requireAuth] }, async () => {
		const policy = await permissionPolicyService.getGlobalPolicy()
		return ok(policy)
	})

	app.get('/api/admin/permission-policy', { preHandler: [requireAdmin] }, async () => {
		const policy = await permissionPolicyService.getGlobalPolicy()
		return ok(policy)
	})

	app.put(
		'/api/admin/permission-policy',
		{ preHandler: [requireAdmin], schema: { body: UpdateGlobalPolicyBody } },
		async (request) => {
			const updated = await permissionPolicyService.updateGlobalPolicy(request.body)
			return ok(updated)
		}
	)

	app.get(
		'/api/admin/approval-events',
		{ preHandler: [requireAdmin], schema: { querystring: ListApprovalEventsQuery } },
		async (request) => {
			const page = await permissionPolicyService.listApprovalAuditEvents(request.query)
			return ok(page)
		}
	)
}
