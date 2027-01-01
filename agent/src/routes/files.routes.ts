// Workspace 文件路由：只读目录浏览/预览/原始流，以及附件流式上传与草稿删除
import type { FastifyInstance } from 'fastify'
import { FileServiceError } from '../files/errors.ts'
import {
	listWorkspaceDir,
	openWorkspaceFileStream,
	readWorkspaceFile,
} from '../files/workspace-files.service.ts'
import {
	deleteWorkspaceUpload,
	saveWorkspaceUpload,
} from '../files/workspace-uploads.service.ts'
import type { RouteContext } from './types.ts'

type WorkspaceParams = { workspaceId: string }
type WorkspaceUploadParams = { workspaceId: string; attachmentId: string }
type WorkspaceListQuery = { user_id?: string; path?: string; hidden?: string }
type WorkspaceFileQuery = { user_id?: string; path?: string; download?: string }
type WorkspaceUploadQuery = { user_id?: string; filename?: string }
type WorkspaceDeleteUploadQuery = { user_id?: string }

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

	await app.register(async (uploadApp) => {
		// 原始二进制流直传，绕过 Fastify 默认 1 MiB body 缓冲
		uploadApp.addContentTypeParser(
			'application/octet-stream',
			(_request, payload, done) => {
				done(null, payload)
			},
		)

		uploadApp.put(
			'/workspaces/:workspaceId/uploads/:attachmentId',
			{ bodyLimit: config.maxUploadBytes + 1024 },
			async (request, reply) => {
				const { workspaceId, attachmentId } = request.params as WorkspaceUploadParams
				const query = request.query as WorkspaceUploadQuery
				const fileName = query.filename?.trim()
				if (!fileName) {
					throw new FileServiceError('INVALID_PATH', 'filename is required')
				}
				const stream = request.body as NodeJS.ReadableStream | undefined
				if (!stream || typeof (stream as AsyncIterable<unknown>)[Symbol.asyncIterator] !== 'function') {
					throw new FileServiceError('INVALID_PATH', 'application/octet-stream body is required')
				}
				const saved = await saveWorkspaceUpload({
					usersRoot: config.usersRoot,
					userId: requireUserId(query.user_id),
					workspaceId,
					attachmentId,
					fileName,
					stream,
					maxBytes: config.maxUploadBytes,
				})
				await reply.code(201).send(saved)
			},
		)
	})

	app.delete('/workspaces/:workspaceId/uploads/:attachmentId', async (request) => {
		const { workspaceId, attachmentId } = request.params as WorkspaceUploadParams
		const query = request.query as WorkspaceDeleteUploadQuery
		const deleted = await deleteWorkspaceUpload({
			usersRoot: config.usersRoot,
			userId: requireUserId(query.user_id),
			workspaceId,
			attachmentId,
		})
		return { deleted }
	})
}
