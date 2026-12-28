import { basename } from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web'
import { Type } from '@fastify/type-provider-typebox'
import type { AppInstance, RouteContext } from '../context.ts'
import { getAuth, requireAuth } from '../hooks/guards.ts'
import { ok } from '../response.ts'

const WorkspaceParams = Type.Object({
	workspaceId: Type.String({ minLength: 1 })
})

const ListFilesQuery = Type.Object({
	path: Type.Optional(Type.String()),
	hidden: Type.Optional(Type.String())
})

const FileContentQuery = Type.Object({
	path: Type.String({ minLength: 1 })
})

const FileRawQuery = Type.Object({
	path: Type.String({ minLength: 1 }),
	download: Type.Optional(Type.String())
})

function isSafeInlineImageMime(contentType: string): boolean {
	const mime = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
	return mime.startsWith('image/') && mime !== 'image/svg+xml'
}

function buildAttachmentHeader(filePath: string): string {
	const fileName = basename(filePath.replaceAll('\\', '/')) || 'download'
	const asciiFallback = fileName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'download'
	const encoded = encodeURIComponent(fileName).replace(/[!'()*]/g, (ch) =>
		`%${ch.charCodeAt(0).toString(16).toUpperCase()}`
	)
	return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`
}

export async function registerWorkspaceFileRoutes(
	app: AppInstance,
	{ workspaceFilesService }: RouteContext
): Promise<void> {
	if (!workspaceFilesService) {
		return
	}

	app.get(
		'/api/workspaces/:workspaceId/files',
		{ preHandler: [requireAuth], schema: { params: WorkspaceParams, querystring: ListFilesQuery } },
		async (request) => {
			const listing = await workspaceFilesService.listDir(
				getAuth(request).userId,
				request.params.workspaceId,
				{
					path: request.query.path,
					includeHidden: request.query.hidden === '1'
				}
			)
			return ok(listing)
		}
	)

	app.get(
		'/api/workspaces/:workspaceId/files/content',
		{ preHandler: [requireAuth], schema: { params: WorkspaceParams, querystring: FileContentQuery } },
		async (request) => {
			const content = await workspaceFilesService.readContent(
				getAuth(request).userId,
				request.params.workspaceId,
				request.query.path
			)
			return ok(content)
		}
	)

	app.get(
		'/api/workspaces/:workspaceId/files/raw',
		{ preHandler: [requireAuth], schema: { params: WorkspaceParams, querystring: FileRawQuery } },
		async (request, reply) => {
			const forceDownload = request.query.download === '1'
			const upstream = await workspaceFilesService.openRaw(
				getAuth(request).userId,
				request.params.workspaceId,
				{
					path: request.query.path,
					download: forceDownload
				}
			)

			const contentType = upstream.headers.get('content-type') || 'application/octet-stream'
			const contentLength = upstream.headers.get('content-length')
			const safeInline = !forceDownload && isSafeInlineImageMime(contentType)

			reply.header('content-type', contentType)
			if (contentLength) {
				reply.header('content-length', contentLength)
			}
			reply.header('x-content-type-options', 'nosniff')
			reply.header('cache-control', 'private, no-store')

			if (safeInline) {
				reply.header('content-security-policy', 'sandbox')
			} else {
				const disposition = upstream.headers.get('content-disposition')
				reply.header(
					'content-disposition',
					disposition && disposition.startsWith('attachment')
						? disposition
						: buildAttachmentHeader(request.query.path)
				)
			}

			if (!upstream.body) {
				return reply.send(Buffer.alloc(0))
			}

			const stream = Readable.fromWeb(upstream.body as unknown as NodeWebReadableStream)
			return reply.send(stream)
		}
	)
}
