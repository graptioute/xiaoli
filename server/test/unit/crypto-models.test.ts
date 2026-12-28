import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox'
import Fastify from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelService } from '../../src/domain/models.service.ts'
import { SessionService } from '../../src/domain/sessions.service.ts'
import type { WorkspaceService } from '../../src/domain/workspace.service.ts'
import type { RouteContext } from '../../src/http/context.ts'
import { registerErrorHandlers } from '../../src/http/errors.ts'
import { registerModelRoutes } from '../../src/http/routes/models.routes.ts'
import { decryptSecret, deriveMasterKey, encryptSecret } from '../../src/lib/crypto.ts'
import { AppError } from '../../src/lib/errors.ts'
import type { AppDb } from '../../src/store/db.ts'
import type { ModelWithProviderRow } from '../../src/store/repositories/models.repo.ts'
import * as modelsRepo from '../../src/store/repositories/models.repo.ts'
import * as sessionsRepo from '../../src/store/repositories/sessions.repo.ts'
import type { SessionRow } from '../../src/store/schema.ts'
import type { WorkerManager } from '../../src/worker/manager.ts'

const MASTER_KEY = deriveMasterKey('test-master-key-at-least-32-bytes-long!')

function makeModelWithProviderRow(overrides?: Partial<ModelWithProviderRow>): ModelWithProviderRow {
	const now = new Date('2026-01-01T00:00:00.000Z')
	return {
		id: 'model-1',
		provider_id: 'prov-1',
		model_id: 'deepseek-chat',
		display_name: 'DeepSeek Chat',
		description: '通用对话模型',
		api: null,
		reasoning: 1,
		default_thinking: 'medium',
		context_window: 128000,
		max_tokens: 8192,
		input_modalities_json: ['text'],
		cost_json: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
		compat_json: null,
		is_default: 1,
		enabled: 1,
		sort_order: 10,
		created_at: now,
		updated_at: now,
		provider_code: 'deepseek',
		provider_name: 'DeepSeek',
		provider_api: 'openai-completions',
		provider_base_url: 'https://api.deepseek.com',
		provider_api_key_enc: encryptSecret('sk-secret-value', MASTER_KEY),
		provider_headers_json: { 'x-gateway': 'internal' },
		provider_enabled: 1,
		provider_sort_order: 10,
		...overrides
	}
}

function makeSessionRow(overrides?: Partial<SessionRow>): SessionRow {
	const now = new Date('2026-01-01T00:00:00.000Z')
	return {
		id: 'sess-1',
		user_id: 'user-1',
		workspace_id: 'ws-1',
		title: '测试会话',
		pi_session_id: null,
		session_file: null,
		status: 'idle',
		model_id: null,
		model: null,
		thinking: null,
		last_run_at: null,
		last_error: null,
		created_at: now,
		updated_at: now,
		pinned_at: null,
		archived_at: null,
		...overrides
	}
}

afterEach(() => {
	vi.restoreAllMocks()
})

describe('crypto secret encryption', () => {
	it('round-trips AES-256-GCM encryption and rejects tampering or wrong key', () => {
		const encrypted = encryptSecret('sk-live-123456', MASTER_KEY)
		expect(decryptSecret(encrypted, MASTER_KEY)).toBe('sk-live-123456')

		const otherKey = deriveMasterKey('another-master-key-32-bytes-long!')
		expect(() => decryptSecret(encrypted, otherKey)).toThrow()

		const tampered = Buffer.from(encrypted)
		tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff
		expect(() => decryptSecret(tampered, MASTER_KEY)).toThrow()
	})
})

describe('ModelService', () => {
	it('returns sanitized public model views without secrets, baseUrl, or headers', async () => {
		vi.spyOn(modelsRepo, 'listModelsWithProvider').mockResolvedValueOnce([
			makeModelWithProviderRow()
		])

		const service = new ModelService({} as AppDb, MASTER_KEY)
		const models = await service.listAvailableModels()
		expect(models).toHaveLength(1)
		expect(models[0]).toEqual({
			id: 'model-1',
			providerCode: 'deepseek',
			providerName: 'DeepSeek',
			modelId: 'deepseek-chat',
			displayName: 'DeepSeek Chat',
			description: '通用对话模型',
			reasoning: true,
			defaultThinking: 'medium',
			contextWindow: 128000,
			maxTokens: 8192,
			inputModalities: ['text'],
			isDefault: true,
			sortOrder: 10
		})
		const serialized = JSON.stringify(models[0])
		expect(serialized).not.toContain('sk-secret-value')
		expect(serialized).not.toContain('api.deepseek.com')
		expect(serialized).not.toContain('x-gateway')
	})

	it('resolves explicit enabled model with decrypted key and rejects disabled/missing models', async () => {
		const findSpy = vi.spyOn(modelsRepo, 'findModelWithProviderById')
		const service = new ModelService({} as AppDb, MASTER_KEY)

		findSpy.mockResolvedValueOnce(makeModelWithProviderRow())
		const resolved = await service.resolveExplicitModel('model-1', 'high')
		expect(resolved.snapshot).toBe('deepseek/deepseek-chat')
		expect(resolved.thinking).toBe('high')
		expect(resolved.runtimeConfig.api_key).toBe('sk-secret-value')
		expect(resolved.runtimeConfig.base_url).toBe('https://api.deepseek.com')
		expect(resolved.runtimeConfig.thinking_level).toBe('high')

		// 非推理模型自动清空 thinking
		findSpy.mockResolvedValueOnce(makeModelWithProviderRow({ reasoning: 0, default_thinking: null }))
		const nonReasoning = await service.resolveExplicitModel('model-1', 'high')
		expect(nonReasoning.thinking).toBeNull()
		expect(nonReasoning.runtimeConfig.thinking_level).toBeUndefined()

		// 已停用模型返回 422
		findSpy.mockResolvedValueOnce(makeModelWithProviderRow({ enabled: 0 }))
		await expect(service.resolveExplicitModel('model-1')).rejects.toMatchObject({
			statusCode: 422
		})

		// Provider 停用返回 422
		findSpy.mockResolvedValueOnce(makeModelWithProviderRow({ provider_enabled: 0 }))
		await expect(service.resolveExplicitModel('model-1')).rejects.toMatchObject({
			statusCode: 422
		})

		// 不存在返回 422
		findSpy.mockResolvedValueOnce(undefined)
		await expect(service.resolveExplicitModel('missing')).rejects.toMatchObject({
			statusCode: 422
		})
	})

	it('enforces admin role on /api/admin/* routes and allows member on GET /api/models', async () => {
		const app = Fastify({ logger: false }).withTypeProvider<TypeBoxTypeProvider>()
		registerErrorHandlers(app)
		app.decorateRequest('auth', null)
		app.addHook('onRequest', async (request) => {
			const role = request.headers['x-test-role'] === 'admin' ? 'admin' : 'member'
			request.auth = {
				userId: 'user-1',
				username: 'alice',
				displayName: 'Alice',
				role,
				mustChangePassword: false
			}
		})

		const modelsService = {
			listAvailableModels: vi.fn().mockResolvedValue([]),
			listAdminProviders: vi.fn().mockResolvedValue([])
		} as unknown as ModelService

		await registerModelRoutes(app, { modelsService } as unknown as RouteContext)

		const memberModels = await app.inject({ method: 'GET', url: '/api/models' })
		expect(memberModels.statusCode).toBe(200)
		expect(memberModels.json()).toEqual({
			code: 'OK',
			message: 'success',
			data: { items: [] }
		})

		const memberAdmin = await app.inject({ method: 'GET', url: '/api/admin/providers' })
		expect(memberAdmin.statusCode).toBe(403)
		expect(memberAdmin.json()).toEqual({
			code: 'FORBIDDEN',
			message: 'Admin privilege required'
		})

		const adminRes = await app.inject({
			method: 'GET',
			url: '/api/admin/providers',
			headers: { 'x-test-role': 'admin' }
		})
		expect(adminRes.statusCode).toBe(200)
		expect(adminRes.json()).toEqual({
			code: 'OK',
			message: 'success',
			data: { items: [] }
		})

		await app.close()
	})
})

describe('SessionService.updateModel', () => {
	it('switches model for idle session, syncs live worker, updates DB, and notifies SSE', async () => {
		vi.spyOn(sessionsRepo, 'findSessionById').mockResolvedValueOnce(makeSessionRow({ status: 'idle' }))
		const updateModelSpy = vi.spyOn(sessionsRepo, 'updateSessionModel').mockResolvedValueOnce()

		const syncLiveModel = vi.fn().mockResolvedValueOnce(true)
		const notifySessionModel = vi.fn()
		const resolveExplicitModel = vi.fn().mockResolvedValueOnce({
			modelId: 'model-2',
			snapshot: 'anthropic/claude-sonnet',
			thinking: 'high',
			cacheKey: 'model-2:high',
			runtimeConfig: { provider: 'anthropic', model: 'claude-sonnet', api_key: 'sk-x', thinking_level: 'high' }
		})

		const service = new SessionService(
			{} as AppDb,
			{} as WorkspaceService,
			{ syncLiveModel, notifySessionModel } as unknown as WorkerManager,
			{ resolveExplicitModel } as unknown as ModelService
		)

		const updated = await service.updateModel('user-1', 'sess-1', { modelId: 'model-2', thinking: 'high' })
		expect(syncLiveModel).toHaveBeenCalledTimes(1)
		expect(updateModelSpy).toHaveBeenCalledWith({}, 'sess-1', {
			modelId: 'model-2',
			model: 'anthropic/claude-sonnet',
			thinking: 'high'
		})
		expect(notifySessionModel).toHaveBeenCalledWith('user-1', 'sess-1', {
			modelId: 'model-2',
			model: 'anthropic/claude-sonnet',
			thinking: 'high'
		})
		expect(updated.modelId).toBe('model-2')
		expect(updated.model).toBe('anthropic/claude-sonnet')
		expect(updated.thinking).toBe('high')
	})

	it('rejects switching model while running, starting, or archived', async () => {
		const findSpy = vi.spyOn(sessionsRepo, 'findSessionById')
		const syncLiveModel = vi.fn()
		const service = new SessionService(
			{} as AppDb,
			{} as WorkspaceService,
			{ syncLiveModel } as unknown as WorkerManager,
			{} as ModelService
		)

		findSpy.mockResolvedValueOnce(makeSessionRow({ status: 'running' }))
		await expect(service.updateModel('user-1', 'sess-1', { modelId: 'm2' })).rejects.toMatchObject({
			statusCode: 409
		})

		findSpy.mockResolvedValueOnce(makeSessionRow({ status: 'starting' }))
		await expect(service.updateModel('user-1', 'sess-1', { modelId: 'm2' })).rejects.toMatchObject({
			statusCode: 409
		})

		findSpy.mockResolvedValueOnce(makeSessionRow({ archived_at: new Date() }))
		await expect(service.updateModel('user-1', 'sess-1', { modelId: 'm2' })).rejects.toMatchObject({
			statusCode: 409
		})

		expect(syncLiveModel).not.toHaveBeenCalled()
	})

	it('propagates worker set_model error without updating DB', async () => {
		vi.spyOn(sessionsRepo, 'findSessionById').mockResolvedValueOnce(makeSessionRow({ status: 'idle' }))
		const updateModelSpy = vi.spyOn(sessionsRepo, 'updateSessionModel').mockResolvedValueOnce()

		const service = new SessionService(
			{} as AppDb,
			{} as WorkspaceService,
			{
				syncLiveModel: vi.fn().mockRejectedValueOnce(new AppError(502, 'BAD_GATEWAY', 'switch failed')),
				notifySessionModel: vi.fn()
			} as unknown as WorkerManager,
			{
				resolveExplicitModel: vi.fn().mockResolvedValueOnce({
					modelId: 'm2',
					snapshot: 'p/m2',
					thinking: null,
					cacheKey: 'm2:',
					runtimeConfig: { provider: 'p', model: 'm2' }
				})
			} as unknown as ModelService
		)

		await expect(service.updateModel('user-1', 'sess-1', { modelId: 'm2' })).rejects.toMatchObject({
			statusCode: 502
		})
		expect(updateModelSpy).not.toHaveBeenCalled()
	})
})
