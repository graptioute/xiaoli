// Workspace 只读文件路由：目录浏览、内容预览、原始文件流
import type { FastifyInstance } from 'fastify'
import { FileServiceError } from '../files/errors.ts'
import {
	listWorkspaceDir,
	openWorkspaceFileStream,
	readWorkspaceFile,
} from '../files/workspace-files.service.ts'
import type { RouteContext } from './types.ts'

type WorkspaceParams = { workspaceId: string }
type WorkspaceListQuery = { user_id?: string; path?: string; hidden?: string }
type WorkspaceFileQuery = { user_id?: string; path?: string; download?: string }

function requireUserId(userId: string | undefined): string {
	const trimmed = userId?.trim()
	if (!trimmed) {
		throw new FileServiceError('INVALID_PATH', 'user_id is required')
	}
	return trimmed
}

function requireFilePath(path: string | undefined): string {
	if (!path || path.trim().length === 0) {
		throw new FileServiceError('INVALID_PATH', 'path is required')
	}
	return path
}

function encodeContentDisposition(fileName: string): string {
	const asciiFallback = fileName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'download'
	const encoded = encodeURIComponent(fileName).replace(/[!'()*]/g, (ch) =>
		`%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
	)
	return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`
}

export async function registerFileRoutes(app: FastifyInstance, { config }: RouteContext): Promise<void> {
	app.get('/workspaces/:workspaceId/files', async (request) => {
		const { workspaceId } = request.params as WorkspaceParams
		const query = request.query as WorkspaceListQuery
		return listWorkspaceDir({
			usersRoot: config.usersRoot,
			userId: requireUserId(query.user_id),
			workspaceId,
			path: query.path,
			includeHidden: query.hidden === '1',
		})
	})

	app.get('/workspaces/:workspaceId/files/content', async (request) => {
		const { workspaceId } = request.params as WorkspaceParams
		const query = request.query as WorkspaceFileQuery
		return readWorkspaceFile({
			usersRoot: config.usersRoot,
			userId: requireUserId(query.user_id),
			workspaceId,
			path: requireFilePath(query.path),
		})
	})

	app.get('/workspaces/:workspaceId/files/raw', async (request, reply) => {
		const { workspaceId } = request.params as WorkspaceParams
		const query = request.query as WorkspaceFileQuery
		const file = await openWorkspaceFileStream({
			usersRoot: config.usersRoot,
			userId: requireUserId(query.user_id),
			workspaceId,
			path: requireFilePath(query.path),
		})

		const forceDownload = query.download === '1' || !file.isSafeInlineImage
		reply.header('content-type', file.mime)
		reply.header('content-length', file.size)
		reply.header('x-content-type-options', 'nosniff')
		if (forceDownload) {
			reply.header('content-disposition', encodeContentDisposition(file.fileName))
		}
		await reply.send(file.stream)
	})
}
