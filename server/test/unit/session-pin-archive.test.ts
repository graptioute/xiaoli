import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox'
import Fastify from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelService } from '../../src/domain/models.service.ts'
import { SessionService } from '../../src/domain/sessions.service.ts'
import type { WorkspaceService } from '../../src/domain/workspace.service.ts'
import type { RouteContext } from '../../src/http/context.ts'
import { registerErrorHandlers } from '../../src/http/errors.ts'
import { registerSessionRoutes } from '../../src/http/routes/sessions.routes.ts'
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
		permission_preset: 'workspace-write',
		sandbox_mode: 'workspace-write',
		approval_policy: 'ask',
		last_run_at: null,
		last_error: null,
		created_at: now,
		updated_at: now,
		pinned_at: null,
		archived_at: null,
		...overrides
	}
}

function makeTestApp(sessionsService: SessionService) {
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
	const context = {
		sessionsService,
		workerManager: {} as WorkerManager
	} as unknown as RouteContext
	return { app, context }
}

afterEach(() => {
	vi.restoreAllMocks()
})

describe('SessionService pin & archive', () => {
	it('pins and unpins active session and rejects pinning archived session', async () => {
		const findSpy = vi.spyOn(sessionsRepo, 'findSessionById')
		const pinSpy = vi.spyOn(sessionsRepo, 'updateSessionPin').mockResolvedValue()

		const service = new SessionService(
			{} as AppDb,
			{} as WorkspaceService,
			{ getPendingApprovals: () => [] } as unknown as WorkerManager,
			{} as ModelService
		)

		findSpy.mockResolvedValueOnce(makeSessionRow())
		const pinned = await service.setPinned('user-1', 'sess-1', true)
		expect(pinned.pinnedAt).not.toBeNull()
		expect(pinSpy).toHaveBeenCalledTimes(1)
		expect(pinSpy.mock.calls[0]?.[2]).toBeInstanceOf(Date)

		findSpy.mockResolvedValueOnce(makeSessionRow({ pinned_at: new Date('2026-01-02T00:00:00.000Z') }))
		const unpinned = await service.setPinned('user-1', 'sess-1', false)
		expect(unpinned.pinnedAt).toBeNull()
		expect(pinSpy.mock.calls[1]?.[2]).toBeNull()

		findSpy.mockResolvedValueOnce(
			makeSessionRow({ archived_at: new Date('2026-01-03T00:00:00.000Z') })
		)
		await expect(service.setPinned('user-1', 'sess-1', true)).rejects.toMatchObject({
			statusCode: 400
		})
	})

	it('archives session (clearing pin), unarchives session, and rejects archiving running session', async () => {
		const findSpy = vi.spyOn(sessionsRepo, 'findSessionById')
		const archiveSpy = vi.spyOn(sessionsRepo, 'updateSessionArchive').mockResolvedValue()

		const service = new SessionService(
			{} as AppDb,
			{} as WorkspaceService,
			{ getPendingApprovals: () => [] } as unknown as WorkerManager,
			{} as ModelService
		)

		findSpy.mockResolvedValueOnce(
			makeSessionRow({ pinned_at: new Date('2026-01-02T00:00:00.000Z') })
		)
		const archived = await service.setArchived('user-1', 'sess-1', true)
		expect(archived.archivedAt).not.toBeNull()
		expect(archived.pinnedAt).toBeNull()
		expect(archiveSpy).toHaveBeenCalledTimes(1)
		expect(archiveSpy.mock.calls[0]?.[2]).toBeInstanceOf(Date)

		findSpy.mockResolvedValueOnce(
			makeSessionRow({ archived_at: new Date('2026-01-03T00:00:00.000Z') })
		)
		const restored = await service.setArchived('user-1', 'sess-1', false)
		expect(restored.archivedAt).toBeNull()
		expect(archiveSpy.mock.calls[1]?.[2]).toBeNull()

		findSpy.mockResolvedValueOnce(makeSessionRow({ status: 'running' }))
		await expect(service.setArchived('user-1', 'sess-1', true)).rejects.toMatchObject({
			statusCode: 409
		})
	})

	it('rejects sending messages to an archived session', async () => {
		const findSpy = vi.spyOn(sessionsRepo, 'findSessionById')
		findSpy.mockResolvedValueOnce(
			makeSessionRow({ archived_at: new Date('2026-01-03T00:00:00.000Z') })
		)

		const sendMessage = vi.fn()
		const service = new SessionService(
			{} as AppDb,
			{} as WorkspaceService,
			{ sendMessage } as unknown as WorkerManager,
			{} as ModelService
		)

		await expect(
			service.sendMessage('user-1', 'sess-1', { text: 'hello' })
		).rejects.toMatchObject({
			statusCode: 409
		})
		expect(sendMessage).not.toHaveBeenCalled()
	})

	it('validates PATCH /api/sessions/:id and forwards archived query on list', async () => {
		const updateFlags = vi.fn().mockResolvedValue({
			id: 'sess-1',
			workspaceId: 'ws-1',
			title: '测试会话',
			status: 'idle',
			modelId: null,
			model: null,
			thinking: null,
			lastError: null,
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-01T00:00:00.000Z',
			pinnedAt: '2026-01-02T00:00:00.000Z',
			archivedAt: null
		})
		const list = vi.fn().mockResolvedValue([])

		const { app, context } = makeTestApp({
			updateFlags,
			list
		} as unknown as SessionService)

		await registerSessionRoutes(app, context)

		const emptyRes = await app.inject({
			method: 'PATCH',
			url: '/api/sessions/sess-1',
			payload: {}
		})
		expect(emptyRes.statusCode).toBe(400)
		expect(emptyRes.json()).toMatchObject({
			code: 'VALIDATION_ERROR',
			message: '请求参数有误',
			errors: expect.any(Array)
		})

		const badTypeRes = await app.inject({
			method: 'PATCH',
			url: '/api/sessions/sess-1',
			payload: { pinned: 'yes' }
		})
		expect(badTypeRes.statusCode).toBe(400)
		expect(badTypeRes.json()).toMatchObject({
			code: 'VALIDATION_ERROR',
			message: '请求参数有误',
			errors: [expect.objectContaining({ field: 'pinned' })]
		})

		const pinRes = await app.inject({
			method: 'PATCH',
			url: '/api/sessions/sess-1',
			payload: { pinned: true }
		})
		expect(pinRes.statusCode).toBe(200)
		expect(pinRes.json()).toMatchObject({
			code: 'OK',
			message: 'success',
			data: { id: 'sess-1', pinnedAt: '2026-01-02T00:00:00.000Z' }
		})
		expect(updateFlags).toHaveBeenCalledWith('user-1', 'sess-1', { pinned: true })

		const archiveRes = await app.inject({
			method: 'PATCH',
			url: '/api/sessions/sess-1',
			payload: { archived: true }
		})
		expect(archiveRes.statusCode).toBe(200)
		expect(archiveRes.json()).toMatchObject({
			code: 'OK',
			message: 'success',
			data: { id: 'sess-1' }
		})
		expect(updateFlags).toHaveBeenCalledWith('user-1', 'sess-1', { archived: true })

		const listRes = await app.inject({
			method: 'GET',
			url: '/api/workspaces/ws-1/sessions?archived=include'
		})
		expect(listRes.statusCode).toBe(200)
		expect(listRes.json()).toEqual({
			code: 'OK',
			message: 'success',
			data: { items: [] }
		})
		expect(list).toHaveBeenCalledWith('user-1', 'ws-1', { archived: 'include' })

		const badListRes = await app.inject({
			method: 'GET',
			url: '/api/workspaces/ws-1/sessions?archived=invalid'
		})
		expect(badListRes.statusCode).toBe(400)

		const renameRes = await app.inject({
			method: 'PATCH',
			url: '/api/sessions/sess-1',
			payload: { title: '新标题' }
		})
		expect(renameRes.statusCode).toBe(200)
		expect(updateFlags).toHaveBeenCalledWith('user-1', 'sess-1', { title: '新标题' })

		await app.close()
	})

	it('renames session and rejects blank title', async () => {
		const findSpy = vi.spyOn(sessionsRepo, 'findSessionById')
		const titleSpy = vi.spyOn(sessionsRepo, 'updateSessionTitle').mockResolvedValue()

		const service = new SessionService(
			{} as AppDb,
			{} as WorkspaceService,
			{ getPendingApprovals: () => [] } as unknown as WorkerManager,
			{} as ModelService
		)

		findSpy.mockResolvedValueOnce(makeSessionRow())
		const renamed = await service.rename('user-1', 'sess-1', '  重命名后的会话  ')
		expect(renamed.title).toBe('重命名后的会话')
		expect(titleSpy).toHaveBeenCalledWith({}, 'sess-1', '重命名后的会话')

		findSpy.mockResolvedValueOnce(makeSessionRow())
		await expect(service.rename('user-1', 'sess-1', '   ')).rejects.toMatchObject({
			statusCode: 400
		})
	})
})
