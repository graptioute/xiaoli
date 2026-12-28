import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import type { WorkspaceFilesService } from '../../src/domain/workspace-files.service.ts'
import type { RouteContext } from '../../src/http/context.ts'
import { registerErrorHandlers } from '../../src/http/errors.ts'
import { registerWorkspaceFileRoutes } from '../../src/http/routes/workspace-files.routes.ts'
import { Errors } from '../../src/lib/errors.ts'

function createTestApp(
	authUserId: string | null,
	workspaceFilesService: Partial<WorkspaceFilesService>
) {
	const app = Fastify({ logger: false }).withTypeProvider<TypeBoxTypeProvider>()
	app.decorateRequest('auth', null)
	app.addHook('onRequest', async (request) => {
		if (authUserId) {
			request.auth = {
				userId: authUserId,
				username: 'tester',
				displayName: 'Tester',
				role: 'member',
				mustChangePassword: false,
				sessionId: 'sess-1'
			}
		}
	})
	registerErrorHandlers(app)
	const context = {
		workspaceFilesService: workspaceFilesService as WorkspaceFilesService
	} as unknown as RouteContext
	return { app, context }
}

describe('workspace-files routes', () => {
	it('returns 401 when unauthenticated', async () => {
		const { app, context } = createTestApp(null, {})
		await registerWorkspaceFileRoutes(app, context)

		const res = await app.inject({ method: 'GET', url: '/api/workspaces/ws-1/files' })
		expect(res.statusCode).toBe(401)
		await app.close()
	})

	it('returns ok envelope for directory listing and file content', async () => {
		const { app, context } = createTestApp('u-1', {
			async listDir(actorUserId, workspaceId, input) {
				expect(actorUserId).toBe('u-1')
				expect(workspaceId).toBe('ws-1')
				expect(input).toEqual({ path: 'src', includeHidden: true })
				return {
					path: 'src',
					exists: true,
					entries: [
						{ name: 'index.ts', path: 'src/index.ts', kind: 'file', size: 12, mtimeMs: 1 }
					]
				}
			},
			async readContent() {
				return {
					kind: 'text',
					path: 'src/index.ts',
					name: 'index.ts',
					size: 12,
					mtimeMs: 1,
					mime: 'text/typescript; charset=utf-8',
					content: 'export {}\n',
					truncated: false
				}
			}
		})
		await registerWorkspaceFileRoutes(app, context)

		const listRes = await app.inject({
			method: 'GET',
			url: '/api/workspaces/ws-1/files?path=src&hidden=1'
		})
		expect(listRes.statusCode).toBe(200)
		expect(listRes.json()).toEqual({
			code: 'OK',
			message: 'success',
			data: {
				path: 'src',
				exists: true,
				entries: [
					{ name: 'index.ts', path: 'src/index.ts', kind: 'file', size: 12, mtimeMs: 1 }
				]
			}
		})

		const contentRes = await app.inject({
			method: 'GET',
			url: '/api/workspaces/ws-1/files/content?path=src/index.ts'
		})
		expect(contentRes.statusCode).toBe(200)
		expect(contentRes.json().data.kind).toBe('text')
		await app.close()
	})

	it('propagates 403/404/413 errors accurately', async () => {
		const { app, context } = createTestApp('u-1', {
			async listDir() {
				throw Errors.forbidden('You do not own this workspace')
			},
			async readContent(_user, _ws, path) {
				if (path === 'missing') throw Errors.notFound('no such file')
				throw Errors.payloadTooLarge('file too large')
			}
		})
		await registerWorkspaceFileRoutes(app, context)

		expect((await app.inject({ method: 'GET', url: '/api/workspaces/ws-2/files' })).statusCode).toBe(403)
		expect(
			(await app.inject({ method: 'GET', url: '/api/workspaces/ws-1/files/content?path=missing' })).statusCode
		).toBe(404)
		expect(
			(await app.inject({ method: 'GET', url: '/api/workspaces/ws-1/files/content?path=huge' })).statusCode
		).toBe(413)
		await app.close()
	})

	it('sets security headers properly on raw image vs SVG/download', async () => {
		const { app, context } = createTestApp('u-1', {
			async openRaw(_user, _ws, input) {
				if (input.path.endsWith('.png')) {
					return new Response(new Uint8Array([1, 2, 3]), {
						headers: { 'content-type': 'image/png', 'content-length': '3' }
					})
				}
				return new Response('<svg/>', {
					headers: { 'content-type': 'image/svg+xml', 'content-length': '6' }
				})
			}
		})
		await registerWorkspaceFileRoutes(app, context)

		const pngRes = await app.inject({
			method: 'GET',
			url: '/api/workspaces/ws-1/files/raw?path=a.png'
		})
		expect(pngRes.statusCode).toBe(200)
		expect(pngRes.headers['x-content-type-options']).toBe('nosniff')
		expect(pngRes.headers['content-security-policy']).toBe('sandbox')
		expect(pngRes.headers['content-disposition']).toBeUndefined()

		const svgRes = await app.inject({
			method: 'GET',
			url: '/api/workspaces/ws-1/files/raw?path=icon.svg'
		})
		expect(svgRes.statusCode).toBe(200)
		expect(svgRes.headers['x-content-type-options']).toBe('nosniff')
		expect(String(svgRes.headers['content-disposition'])).toMatch(/^attachment;/)

		const dlPngRes = await app.inject({
			method: 'GET',
			url: '/api/workspaces/ws-1/files/raw?path=a.png&download=1'
		})
		expect(dlPngRes.statusCode).toBe(200)
		expect(String(dlPngRes.headers['content-disposition'])).toMatch(/^attachment;/)
		await app.close()
	})
})
