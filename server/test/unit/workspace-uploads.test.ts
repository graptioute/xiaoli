import multipart from '@fastify/multipart'
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox'
import Fastify from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import type { ServerConfig } from '../../src/config.ts'
import { AttachmentsService } from '../../src/domain/attachments.service.ts'
import type { ModelService } from '../../src/domain/models.service.ts'
import { SessionService } from '../../src/domain/sessions.service.ts'
import type { WorkspaceFilesService } from '../../src/domain/workspace-files.service.ts'
import type { WorkspaceService } from '../../src/domain/workspace.service.ts'
import type { RouteContext } from '../../src/http/context.ts'
import { registerErrorHandlers } from '../../src/http/errors.ts'
import { registerSessionRoutes } from '../../src/http/routes/sessions.routes.ts'
import { registerWorkspaceFileRoutes } from '../../src/http/routes/workspace-files.routes.ts'
import { Errors } from '../../src/lib/errors.ts'
import type { AppDb } from '../../src/store/db.ts'
import * as attachmentsRepo from '../../src/store/repositories/attachments.repo.ts'
import * as sessionsRepo from '../../src/store/repositories/sessions.repo.ts'
import type { SessionRow, WorkspaceAttachmentRow, WorkspaceRow } from '../../src/store/schema.ts'
import type { WorkerManager } from '../../src/worker/manager.ts'
import type { AgentClient } from '../../src/worker/transport/client.ts'

function makeWorkspaceRow(overrides?: Partial<WorkspaceRow>): WorkspaceRow {
	const now = new Date('2026-01-01T00:00:00.000Z')
	return {
		id: 'ws-1',
		user_id: 'u-1',
		name: 'WS',
		slug: 'ws',
		path: 'workspaces/ws-1',
		description: null,
		settings_json: null,
		status: 'active',
		created_at: now,
		updated_at: now,
		archived_at: null,
		deleted_at: null,
		...overrides
	}
}

function makeAttachmentRow(overrides?: Partial<WorkspaceAttachmentRow>): WorkspaceAttachmentRow {
	const now = new Date('2026-01-01T00:00:00.000Z')
	return {
		id: 'att-1',
		user_id: 'u-1',
		workspace_id: 'ws-1',
		session_id: null,
		original_name: 'a.png',
		storage_path: '.xiaoli/uploads/att-1/a.png',
		mime_type: 'image/png',
		kind: 'image',
		size_bytes: 123,
		sha256: 'a'.repeat(64),
		created_at: now,
		attached_at: null,
		deleted_at: null,
		...overrides
	}
}

function makeSessionRow(overrides?: Partial<SessionRow>): SessionRow {
	const now = new Date('2026-01-01T00:00:00.000Z')
	return {
		id: 'sess-1',
		user_id: 'u-1',
		workspace_id: 'ws-1',
		title: 'Test',
		pi_session_id: null,
		session_file: null,
		status: 'idle',
		model_id: 'm-1',
		model: 'deepseek/chat',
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

function buildMultipartPayload(fieldName: string, fileName: string, content: Buffer) {
	const boundary = '----xiaoliTestBoundary'
	const head = Buffer.from(
		`--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`
	)
	const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
	return {
		contentType: `multipart/form-data; boundary=${boundary}`,
		payload: Buffer.concat([head, content, tail])
	}
}

describe('AttachmentsService & upload routes', () => {
	it('uploads multipart file and returns 201 envelope', async () => {
		const app = Fastify({ logger: false }).withTypeProvider<TypeBoxTypeProvider>()
		await app.register(multipart, { limits: { fileSize: 1024, files: 1 } })
		app.decorateRequest('auth', null)
		app.addHook('onRequest', async (request) => {
			request.auth = {
				userId: 'u-1',
				username: 'alice',
				displayName: 'Alice',
				role: 'member',
				mustChangePassword: false,
				sessionId: 's-1'
			}
		})
		registerErrorHandlers(app)

		const upload = vi.fn().mockResolvedValue({
			id: 'att-1',
			name: 'hello.txt',
			path: '.xiaoli/uploads/att-1/hello.txt',
			mime: 'text/plain; charset=utf-8',
			size: 5,
			kind: 'file'
		})
		const deleteDraft = vi.fn().mockResolvedValue(undefined)

		const context = {
			config: { uploads: { maxFileBytes: 1024 } } as ServerConfig,
			workspaceFilesService: {} as WorkspaceFilesService,
			attachmentsService: { upload, deleteDraft } as unknown as AttachmentsService
		} as unknown as RouteContext
		await registerWorkspaceFileRoutes(app, context)

		const mp = buildMultipartPayload('file', 'hello.txt', Buffer.from('hello'))
		const res = await app.inject({
			method: 'POST',
			url: '/api/workspaces/ws-1/uploads',
			headers: { 'content-type': mp.contentType },
			payload: mp.payload
		})
		expect(res.statusCode).toBe(201)
		expect(res.json()).toEqual({
			code: 'OK',
			message: 'success',
			data: {
				id: 'att-1',
				name: 'hello.txt',
				path: '.xiaoli/uploads/att-1/hello.txt',
				mime: 'text/plain; charset=utf-8',
				size: 5,
				kind: 'file'
			}
		})

		const delRes = await app.inject({
			method: 'DELETE',
			url: '/api/workspaces/ws-1/uploads/att-1'
		})
		expect(delRes.statusCode).toBe(200)
		expect(deleteDraft).toHaveBeenCalledWith('u-1', 'ws-1', 'att-1')

		await app.close()
	})

	it('rejects oversized multipart upload with 413 and cleans up draft', async () => {
		const app = Fastify({ logger: false }).withTypeProvider<TypeBoxTypeProvider>()
		await app.register(multipart, { limits: { fileSize: 16, files: 1 } })
		app.decorateRequest('auth', null)
		app.addHook('onRequest', async (request) => {
			request.auth = {
				userId: 'u-1',
				username: 'alice',
				displayName: 'Alice',
				role: 'member',
				mustChangePassword: false,
				sessionId: 's-1'
			}
		})
		registerErrorHandlers(app)

		const upload = vi.fn().mockImplementation(async (_u, _ws, input: { stream: NodeJS.ReadableStream }) => {
			for await (const _chunk of input.stream) {
				// drain
			}
			return {
				id: 'att-big',
				name: 'big.bin',
				path: '.xiaoli/uploads/att-big/big.bin',
				mime: 'application/octet-stream',
				size: 16,
				kind: 'file'
			}
		})
		const deleteDraft = vi.fn().mockResolvedValue(undefined)

		const context = {
			config: { uploads: { maxFileBytes: 16 } } as ServerConfig,
			workspaceFilesService: {} as WorkspaceFilesService,
			attachmentsService: { upload, deleteDraft } as unknown as AttachmentsService
		} as unknown as RouteContext
		await registerWorkspaceFileRoutes(app, context)

		const mp = buildMultipartPayload('file', 'big.bin', Buffer.alloc(64))
		const res = await app.inject({
			method: 'POST',
			url: '/api/workspaces/ws-1/uploads',
			headers: { 'content-type': mp.contentType },
			payload: mp.payload
		})
		expect(res.statusCode).toBe(413)
		expect(deleteDraft).toHaveBeenCalledWith('u-1', 'ws-1', 'att-big')
		await app.close()
	})

	it('prevents deleting already-attached drafts with 409', async () => {
		const findSpy = vi.spyOn(attachmentsRepo, 'findAttachmentById')
		findSpy.mockResolvedValueOnce(makeAttachmentRow({ attached_at: new Date() }))

		const service = new AttachmentsService(
			{} as AppDb,
			{ getOwned: vi.fn().mockResolvedValue(makeWorkspaceRow()) } as unknown as WorkspaceService,
			{ deleteWorkspaceUpload: vi.fn() } as unknown as AgentClient
		)
		await expect(service.deleteDraft('u-1', 'ws-1', 'att-1')).rejects.toMatchObject({
			statusCode: 409,
			code: 'CONFLICT'
		})
		findSpy.mockRestore()
	})

	it('validates ownership, workspace, deleted status, and image count on resolveForMessage', async () => {
		const findManySpy = vi.spyOn(attachmentsRepo, 'findAttachmentsByIds')
		const service = new AttachmentsService(
			{} as AppDb,
			{} as WorkspaceService,
			{} as AgentClient,
			{ maxAttachmentsPerMessage: 10, maxImagesPerMessage: 5 }
		)

		findManySpy.mockResolvedValueOnce([makeAttachmentRow({ workspace_id: 'ws-other' })])
		await expect(service.resolveForMessage('u-1', 'ws-1', ['att-1'])).rejects.toMatchObject({
			statusCode: 400,
			code: 'BAD_REQUEST'
		})

		const sixImages = Array.from({ length: 6 }, (_, i) =>
			makeAttachmentRow({ id: `img-${i}`, storage_path: `.xiaoli/uploads/img-${i}/a.png` })
		)
		findManySpy.mockResolvedValueOnce(sixImages)
		await expect(
			service.resolveForMessage('u-1', 'ws-1', sixImages.map((x) => x.id))
		).rejects.toMatchObject({
			statusCode: 400,
			code: 'BAD_REQUEST'
		})

		findManySpy.mockRestore()
	})

	it('allows attachment-only sendMessage and rejects empty text + empty attachments', async () => {
		const findSessionSpy = vi.spyOn(sessionsRepo, 'findSessionById')
		const statusSpy = vi.spyOn(sessionsRepo, 'updateSessionStatus').mockResolvedValue(undefined)
		const bindingSpy = vi.spyOn(sessionsRepo, 'updateSessionBinding').mockResolvedValue(undefined)
		const resolvedAtt = {
			id: 'att-1',
			name: 'a.png',
			path: '.xiaoli/uploads/att-1/a.png',
			mime: 'image/png',
			size: 123,
			kind: 'image' as const
		}

		const resolveForMessage = vi.fn().mockResolvedValue([resolvedAtt])
		const markAttached = vi.fn().mockResolvedValue(undefined)
		const workerSendMessage = vi.fn().mockResolvedValue({
			reqId: 'req-1',
			sessionFile: 'sessions/ws-1/sess-1.jsonl',
			piSessionId: 'pi-1'
		})

		const service = new SessionService(
			{} as AppDb,
			{} as WorkspaceService,
			{
				sendMessage: workerSendMessage,
				notifySessionStatus: vi.fn(),
				notifySessionModel: vi.fn()
			} as unknown as WorkerManager,
			{
				resolveForSessionRun: vi.fn().mockResolvedValue(null)
			} as unknown as ModelService,
			{ resolveForMessage, markAttached } as unknown as AttachmentsService
		)

		findSessionSpy.mockResolvedValueOnce(makeSessionRow())
		await expect(service.sendMessage('u-1', 'sess-1', { text: '   ' })).rejects.toEqual(
			Errors.badRequest('消息内容和附件不能同时为空')
		)

		findSessionSpy.mockResolvedValueOnce(makeSessionRow())
		const res = await service.sendMessage('u-1', 'sess-1', { text: '', attachmentIds: ['att-1'] })
		expect(res).toEqual({ accepted: true, duplicated: false, reqId: 'req-1' })
		expect(workerSendMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				text: '',
				attachments: [resolvedAtt]
			})
		)
		expect(markAttached).toHaveBeenCalledWith(['att-1'], 'sess-1')

		const app = Fastify({ logger: false }).withTypeProvider<TypeBoxTypeProvider>()
		app.decorateRequest('auth', null)
		app.addHook('onRequest', async (request) => {
			request.auth = {
				userId: 'u-1',
				username: 'alice',
				displayName: 'Alice',
				role: 'member',
				mustChangePassword: false,
				sessionId: 's-1'
			}
		})
		registerErrorHandlers(app)
		await registerSessionRoutes(app, {
			sessionsService: service,
			workerManager: {} as WorkerManager
		} as unknown as RouteContext)

		findSessionSpy.mockResolvedValueOnce(makeSessionRow())
		const httpRes = await app.inject({
			method: 'POST',
			url: '/api/sessions/sess-1/messages',
			payload: { attachmentIds: ['att-1'] }
		})
		expect(httpRes.statusCode).toBe(202)
		await app.close()

		findSessionSpy.mockRestore()
		statusSpy.mockRestore()
		bindingSpy.mockRestore()
	})
})
