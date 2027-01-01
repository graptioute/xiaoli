// 工作区只读文件路由：目录浏览、内容预览与原始文件流/下载（鉴权并校验工作区归属后代理至 worker agent）
import { basename } from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web'
import { Type } from '@fastify/type-provider-typebox'
import { Errors } from '../../lib/errors.ts'
import type { AppInstance, RouteContext } from '../context.ts'
import { getAuth, requireAuth } from '../hooks/guards.ts'
import { ok } from '../response.ts'

const WorkspaceParams = Type.Object({
	workspaceId: Type.String({ minLength: 1 })
})

const WorkspaceUploadParams = Type.Object({
	workspaceId: Type.String({ minLength: 1 }),
	attachmentId: Type.String({ minLength: 1, maxLength: 64 })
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

/** 仅允许非 SVG 的 image/* 类型内联展示，避免 SVG 内联脚本引发 XSS */
function isSafeInlineImageMime(contentType: string): boolean {
	const mime = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
	return mime.startsWith('image/') && mime !== 'image/svg+xml'
}

/** 构造符合 RFC 5987 的附件下载响应头（含 ASCII 回退名与 UTF-8 百分号编码名） */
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
	{ workspaceFilesService, attachmentsService, config }: RouteContext
): Promise<void> {
	if (!workspaceFilesService) {
		return
	}

	/**
	 * GET /api/workspaces/:workspaceId/files
	 * 获取工作区指定目录的文件与子目录列表（需登录并校验工作区归属）。
	 * Query：
	 * - `path`（可选）：相对工作区根目录的路径，留空表示根目录。
	 * - `hidden`（可选）：传 `'1'` 时包含隐藏条目。
	 * 返回：`ok(WorkspaceDirListing)`。
	 */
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

	/**
	 * GET /api/workspaces/:workspaceId/files/content
	 * 读取工作区单个文件的预览内容与元信息（需登录并校验工作区归属）。
	 * Query：
	 * - `path`（必填）：相对工作区根目录的文件路径。
	 * 返回：`ok(WorkspaceFileContent)`，按文件类型区分 `text`、`image`、`binary`、`too_large`。
	 */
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

	/**
	 * GET /api/workspaces/:workspaceId/files/raw
	 * 流式输出工作区原始文件字节流，用于图片内联展示或文件下载（需登录并校验工作区归属）。
	 * Query：
	 * - `path`（必填）：相对工作区根目录的文件路径。
	 * - `download`（可选）：传 `'1'` 时强制以附件形式下载。
	 * 安全响应头：统一附加 `X-Content-Type-Options: nosniff` 与 `Cache-Control: private, no-store`；
	 * 仅在非强制下载且为安全图片（非 SVG 的 `image/*`）时附加 `Content-Security-Policy: sandbox` 允许内联展示，
	 * 其余情况强制以 `Content-Disposition: attachment` 下载。
	 */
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

	if (!attachmentsService) {
		return
	}

	/**
	 * POST /api/workspaces/:workspaceId/uploads
	 * 以 multipart/form-data 上传单个附件到工作区 `.xiaoli/uploads/`（需登录并校验工作区归属）。
	 */
	app.post(
		'/api/workspaces/:workspaceId/uploads',
		{ preHandler: [requireAuth], schema: { params: WorkspaceParams } },
		async (request, reply) => {
			if (!request.isMultipart()) {
				throw Errors.badRequest('请使用 multipart/form-data 上传文件')
			}
			const part = await request.file()
			if (!part) {
				throw Errors.badRequest('缺少上传文件')
			}

			const attachment = await attachmentsService.upload(
				getAuth(request).userId,
				request.params.workspaceId,
				{
					fileName: part.filename || 'file',
					stream: part.file
				}
			)

			// 若 multipart 在流结束时标记截断，删除刚落盘的文件并返回 413
			if (part.file.truncated) {
				await attachmentsService
					.deleteDraft(getAuth(request).userId, request.params.workspaceId, attachment.id)
					.catch(() => undefined)
				throw Errors.payloadTooLarge(
					`文件大小超过限制（最大 ${Math.floor(config.uploads.maxFileBytes / (1024 * 1024))} MiB）`
				)
			}

			return reply.code(201).send(ok(attachment))
		}
	)

	/**
	 * DELETE /api/workspaces/:workspaceId/uploads/:attachmentId
	 * 删除尚未随消息发送的草稿附件。
	 */
	app.delete(
		'/api/workspaces/:workspaceId/uploads/:attachmentId',
		{ preHandler: [requireAuth], schema: { params: WorkspaceUploadParams } },
		async (request) => {
			await attachmentsService.deleteDraft(
				getAuth(request).userId,
				request.params.workspaceId,
				request.params.attachmentId
			)
			return ok(null)
		}
	)
}
