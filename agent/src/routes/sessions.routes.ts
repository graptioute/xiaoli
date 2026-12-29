// 会话生命周期路由：创建/复用（POST /sessions）、强制关闭（DELETE /sessions/:id）与只读历史读取（GET /sessions/:id/messages）
// 会话运行期间的控制指令（prompt/abort/compact/set_model/shutdown）全部走 WS /sessions/:id
import type { FastifyInstance } from 'fastify'
import { PathError } from '../paths.ts'
import type { EnsureSessionBody } from '../protocol/protocol.ts'
import { readSessionMessages } from '../session/history/reader.ts'
import type { StartRequest } from '../session/manager.ts'
import type { RouteContext, SessionMessagesQuery, SessionParams } from './types.ts'

export async function registerSessionRoutes(app: FastifyInstance, { config, manager }: RouteContext): Promise<void> {
	app.post('/sessions', async (request, reply) => {
		const body = request.body as EnsureSessionBody
		let initConfig: Record<string, unknown>
		if (body.model_config && body.model_config.provider && body.model_config.model) {
			initConfig = {
				model_config: body.model_config,
			}
		} else {
			const provider = body.provider ?? config.defaultModel.provider
			const model = body.model ?? config.defaultModel.model
			const api = body.api ?? config.defaultModel.api
			const baseUrl = body.base_url ?? config.defaultModel.baseUrl
			const apiKey = body.api_key ?? config.defaultModel.apiKey
			const maxTokens = body.max_tokens ?? config.defaultModel.maxTokens
			initConfig = {
				provider,
				model,
				...(api ? { api } : {}),
				...(baseUrl ? { base_url: baseUrl } : {}),
				...(apiKey ? { api_key: apiKey } : {}),
				...(maxTokens ? { max_tokens: maxTokens } : {}),
				...(body.thinking_level ? { thinking_level: body.thinking_level } : {}),
			}
		}
		if (body.permission_config) {
			initConfig.permission_config = body.permission_config
		}
		const start: StartRequest = {
			sessionId: body.session_id,
			userId: body.user_id,
			workspaceId: body.workspace_id,
			sessionFile: body.session_file ?? null,
			initConfig,
		}
		const { pid, epoch, reused, sessionFile, piSessionId } = await manager.ensure(start)
		await reply.code(reused ? 200 : 201).send({
			req_id: body.req_id,
			ok: true,
			pid,
			epoch,
			reused,
			session_file: sessionFile,
			pi_session_id: piSessionId,
		})
	})

	app.get('/sessions/:id/messages', async (request) => {
		const { id } = request.params as SessionParams
		const query = (request.query ?? {}) as SessionMessagesQuery

		if (!query.user_id || !query.workspace_id) {
			throw new PathError('user_id and workspace_id are required')
		}

		let limit: number | undefined
		if (query.limit !== undefined) {
			const parsed = Number(query.limit)
			if (!Number.isInteger(parsed) || parsed < 1) {
				throw new PathError('limit must be a positive integer')
			}
			limit = Math.min(parsed, 100)
		}

		const isLiveRunning = manager.get(id)?.summary().state === 'running'
		return readSessionMessages({
			usersRoot: config.usersRoot,
			userId: query.user_id,
			workspaceId: query.workspace_id,
			sessionId: id,
			sessionFile: query.session_file ?? null,
			limit,
			before: query.before,
			isLiveRunning,
		})
	})

	app.delete('/sessions/:id', async (request, reply) => {
		const { id } = request.params as SessionParams
		const closed = await manager.shutdown(id)
		await reply.code(closed ? 200 : 404).send({ ok: closed })
	})
}
