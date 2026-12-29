import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox'
import type {
	FastifyBaseLogger,
	FastifyInstance,
	RawReplyDefaultExpression,
	RawRequestDefaultExpression,
	RawServerDefault
} from 'fastify'
import type { ServerConfig } from '../config.ts'
import type { AuthService } from '../domain/auth.service.ts'
import type { ModelService } from '../domain/models.service.ts'
import type { PermissionPolicyService } from '../domain/permission-policy.service.ts'
import type { SessionService } from '../domain/sessions.service.ts'
import type { WorkspaceFilesService } from '../domain/workspace-files.service.ts'
import type { WorkspaceService } from '../domain/workspace.service.ts'
import type { AppDb } from '../store/db.ts'
import type { AppRedis } from '../store/redis.ts'
import type { WorkerManager } from '../worker/manager.ts'


export type AppInstance = FastifyInstance<
	RawServerDefault,
	RawRequestDefaultExpression,
	RawReplyDefaultExpression,
	FastifyBaseLogger,
	TypeBoxTypeProvider
>

export type RouteContext = {
	config: ServerConfig,
	log: FastifyBaseLogger,
	db?: AppDb,
	redis?: AppRedis,
	authService?: AuthService,
	modelsService?: ModelService,
	permissionPolicyService?: PermissionPolicyService,
	sessionsService?: SessionService,
	workspacesService?: WorkspaceService,
	workspaceFilesService?: WorkspaceFilesService,
	workerManager?: WorkerManager
}
