import cookie from '@fastify/cookie'
import multipart from '@fastify/multipart'
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox'
import Fastify from 'fastify'
import { RedisLoginGuard } from '../auth/guard/RedisLoginGuard.ts'
import type { ServerConfig } from '../config.ts'
import { AttachmentsService } from '../domain/attachments.service.ts'
import { AuthService } from '../domain/auth.service.ts'
import { ModelService } from '../domain/models.service.ts'
import { SessionService } from '../domain/sessions.service.ts'
import { WorkspaceFilesService } from '../domain/workspace-files.service.ts'
import { WorkspaceService } from '../domain/workspace.service.ts'
import type { AppDb } from '../store/db.ts'
import type { AppRedis } from '../store/redis.ts'
import { RedisAuthTokenStore } from '../store/repositories/auth-token.redis.ts'
import { WorkerManager } from '../worker/manager.ts'
import { AgentClient } from '../worker/transport/client.ts'
import type { AppInstance, RouteContext } from './context.ts'
import { registerErrorHandlers } from './errors.ts'
import { registerAuthHook } from './hooks/auth.ts'
import { registerOriginCheck } from './hooks/origin.ts'
import { registerAuthRoutes } from './routes/auth.routes.ts'
import { registerHealthRoutes } from './routes/health.routes.ts'
import { registerModelRoutes } from './routes/models.routes.ts'
import { registerSessionRoutes } from './routes/sessions.routes.ts'
import { registerWorkspaceFileRoutes } from './routes/workspace-files.routes.ts'
import { registerWorkspaceRoutes } from './routes/workspaces.routes.ts'

export type ControlPlaneService = {
	app: AppInstance,
	close: () => Promise<void>
}

export type ServerDeps = {
	db?: AppDb,
	redis?: AppRedis,
	connectAgent?: boolean
}

export async function createServer(config: ServerConfig, deps: ServerDeps = {}): Promise<ControlPlaneService> {
	const app = Fastify({
		logger: { level: config.logLevel },
		bodyLimit: 1024 * 1024
	}).withTypeProvider<TypeBoxTypeProvider>()

	await app.register(cookie)
	await app.register(multipart, {
		limits: {
			fileSize: config.uploads.maxFileBytes,
			files: 1,
			fields: 4
		}
	})

	let authService: AuthService | undefined
	if (deps.db && deps.redis) {
		const tokenStore = new RedisAuthTokenStore(deps.redis)
		const guard = new RedisLoginGuard(deps.redis)
		authService = new AuthService(deps.db, tokenStore, guard, config.auth)
	}

	let workerManager: WorkerManager | undefined
	let modelsService: ModelService | undefined
	let workspacesService: WorkspaceService | undefined
	let workspaceFilesService: WorkspaceFilesService | undefined
	let attachmentsService: AttachmentsService | undefined
	let sessionsService: SessionService | undefined
	if (deps.db) {
		const agentClient = new AgentClient(config.agentUrl, config.agentJoinToken)
		workerManager = new WorkerManager({
			agentUrl: config.agentUrl,
			joinToken: config.agentJoinToken,
			db: deps.db,
			log: app.log,
			client: agentClient
		})
		if (deps.connectAgent ?? true) {
			workerManager.start()
		}
		modelsService = new ModelService(deps.db, config.masterKey)
		workspacesService = new WorkspaceService(deps.db)
		workspaceFilesService = new WorkspaceFilesService(workspacesService, agentClient)
		attachmentsService = new AttachmentsService(deps.db, workspacesService, agentClient, {
			maxAttachmentsPerMessage: config.uploads.maxAttachmentsPerMessage,
			maxImagesPerMessage: config.uploads.maxImagesPerMessage
		})
		sessionsService = new SessionService(
			deps.db,
			workspacesService,
			workerManager,
			modelsService,
			attachmentsService
		)
	}

	const context: RouteContext = {
		config,
		log: app.log,
		db: deps.db,
		redis: deps.redis,
		authService,
		modelsService,
		workspacesService,
		workspaceFilesService,
		attachmentsService,
		sessionsService,
		workerManager
	}

	registerOriginCheck(app, context)
	registerAuthHook(app, context)
	registerErrorHandlers(app)

	await registerHealthRoutes(app, context)
	await registerAuthRoutes(app, context)
	await registerModelRoutes(app, context)
	await registerWorkspaceRoutes(app, context)
	await registerWorkspaceFileRoutes(app, context)
	await registerSessionRoutes(app, context)

	return {
		app,
		close: async () => {
			workerManager?.close()
			await app.close()
		}
	}
}
