import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox'
import Fastify from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import type { ModelService } from '../../src/domain/models.service.ts'
import { SessionService } from '../../src/domain/sessions.service.ts'
import type { WorkspaceService } from '../../src/domain/workspace.service.ts'
import type { RouteContext } from '../../src/http/context.ts'
import { registerErrorHandlers } from '../../src/http/errors.ts'
import { registerSessionRoutes } from '../../src/http/routes/sessions.routes.ts'
import { AppError } from '../../src/lib/errors.ts'
import type { AppDb } from '../../src/store/db.ts'
import * as sessionsRepo from '../../src/store/repositories/sessions.repo.ts'
import type { SessionRow } from '../../src/store/schema.ts'
import type { WorkerManager } from '../../src/worker/manager.ts'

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

describe('SessionService.getMessages & GET /api/sessions/:id/messages', () => {
	it('rejects missing session with 404 and non-owner with 403', async () => {
		const findSpy = vi.spyOn(sessionsRepo, 'findSessionById')
		const getSessionMessages = vi.fn()

		const service = new SessionService(
			{} as AppDb,
			{} as WorkspaceService,
			{ getSessionMessages } as unknown as WorkerManager,
			{} as ModelService
		)

		findSpy.mockResolvedValueOnce(undefined)
		await expect(service.getMessages('user-1', 'missing', {})).rejects.toMatchObject({
			statusCode: 404,
			code: 'NOT_FOUND'
		})

		findSpy.mockResolvedValueOnce(makeSessionRow({ user_id: 'user-2' }))
		await expect(service.getMessages('user-1', 'sess-1', {})).rejects.toMatchObject({
			statusCode: 403,
			code: 'FORBIDDEN'
		})

		expect(getSessionMessages).not.toHaveBeenCalled()
		findSpy.mockRestore()
	})

	it('forwards sessionFile fallback, limit, and before to WorkerManager and maps response', async () => {
		const findSpy = vi.spyOn(sessionsRepo, 'findSessionById')
		findSpy.mockResolvedValueOnce(makeSessionRow({ session_file: null }))

		const getSessionMessages = vi.fn().mockResolvedValue({
			messages: [
				{ id: 'm1', role: 'user', createdAt: '2026-01-01T00:00:01.000Z', text: 'hi' }
			],
			has_more: true,
			next_before: 'm1'
		})

		const service = new SessionService(
			{} as AppDb,
			{} as WorkspaceService,
			{ getSessionMessages } as unknown as WorkerManager,
			{} as ModelService
		)

		const result = await service.getMessages('user-1', 'sess-1', { limit: 25, before: 'm2' })
		expect(getSessionMessages).toHaveBeenCalledWith({
			sessionId: 'sess-1',
			userId: 'user-1',
			workspaceId: 'ws-1',
			sessionFile: 'sessions/ws-1/sess-1.jsonl',
			limit: 25,
			before: 'm2'
		})
		expect(result).toEqual({
			messages: [
				{ id: 'm1', role: 'user', createdAt: '2026-01-01T00:00:01.000Z', text: 'hi' }
			],
			hasMore: true,
			nextBefore: 'm1'
		})
		findSpy.mockRestore()
	})

	it('validates query params and returns 200 through Fastify route', async () => {
		const app = Fastify({ logger: false }).withTypeProvider<TypeBoxTypeProvider>()
		registerErrorHandlers(app)
		app.decorateRequest('auth', null)
		app.addHook('onRequest', async (request) => {
			request.auth = {
				userId: 'user-1',
				username: 'alice',
				displayName: 'Alice',
				role: 'member',
				mustChangePassword: false
			}
		})

		const getMessages = vi.fn().mockResolvedValue({
			messages: [
				{ id: 'm1', role: 'user', createdAt: '2026-01-01T00:00:01.000Z', text: 'hello' }
			],
			hasMore: false,
			nextBefore: null
		})

		const context = {
			sessionsService: { getMessages } as unknown as SessionService,
			workerManager: {} as WorkerManager
		} as unknown as RouteContext

		await registerSessionRoutes(app, context)

		const badLow = await app.inject({
			method: 'GET',
			url: '/api/sessions/sess-1/messages?limit=0'
		})
		expect(badLow.statusCode).toBe(400)
		expect(badLow.json()).toMatchObject({
			code: 'VALIDATION_ERROR',
			message: '请求参数有误',
			errors: [expect.objectContaining({ field: 'limit' })]
		})

		const badHigh = await app.inject({
			method: 'GET',
			url: '/api/sessions/sess-1/messages?limit=101'
		})
		expect(badHigh.statusCode).toBe(400)
		expect(badHigh.json()).toMatchObject({
			code: 'VALIDATION_ERROR',
			message: '请求参数有误',
			errors: [expect.objectContaining({ field: 'limit' })]
		})

		const ok = await app.inject({
			method: 'GET',
			url: '/api/sessions/sess-1/messages?limit=20&before=m2'
		})
		expect(ok.statusCode).toBe(200)
		expect(getMessages).toHaveBeenCalledWith('user-1', 'sess-1', { limit: 20, before: 'm2' })
		expect(ok.json()).toEqual({
			code: 'OK',
			message: 'success',
			data: {
				items: [
					{ id: 'm1', role: 'user', createdAt: '2026-01-01T00:00:01.000Z', text: 'hello' }
				],
				hasMore: false,
				nextBefore: null
			}
		})

		await app.close()
	})

	it('propagates AppError from service cleanly', async () => {
		const app = Fastify({ logger: false }).withTypeProvider<TypeBoxTypeProvider>()
		registerErrorHandlers(app)
		app.decorateRequest('auth', null)
		app.addHook('onRequest', async (request) => {
			request.auth = {
				userId: 'user-1',
				username: 'alice',
				displayName: 'Alice',
				role: 'member',
				mustChangePassword: false
			}
		})

		const getMessages = vi.fn().mockRejectedValue(new AppError(403, 'FORBIDDEN', 'nope'))
		const context = {
			sessionsService: { getMessages } as unknown as SessionService,
			workerManager: {} as WorkerManager
		} as unknown as RouteContext

		await registerSessionRoutes(app, context)
		const res = await app.inject({ method: 'GET', url: '/api/sessions/sess-1/messages' })
		expect(res.statusCode).toBe(403)
		expect(res.json()).toEqual({
			code: 'FORBIDDEN',
			message: 'nope'
		})
		await app.close()
	})
})
