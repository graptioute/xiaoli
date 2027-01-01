// Workspace 附件上传落盘与草稿删除服务（流式写入 + 魔数检测 + 防符号链接逃逸）
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { chmod, lstat, mkdir, rename, rm } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { assertSafeSegment, PathError } from '../paths.ts'
import type { UploadedWorkspaceAttachment } from '../protocol/protocol.ts'
import { FileServiceError } from './errors.ts'
import {
	isWithinRoot,
	resolveWorkspaceUploadsDir,
	sanitizeUploadFileName,
} from './workspace-path.ts'

const DEFAULT_BINARY_MIME = 'application/octet-stream'

const NON_IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
	'.txt': 'text/plain; charset=utf-8',
	'.log': 'text/plain; charset=utf-8',
	'.md': 'text/markdown; charset=utf-8',
	'.markdown': 'text/markdown; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.jsonc': 'application/json; charset=utf-8',
	'.jsonl': 'application/x-ndjson; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.cjs': 'text/javascript; charset=utf-8',
	'.jsx': 'text/javascript; charset=utf-8',
	'.ts': 'text/typescript; charset=utf-8',
	'.mts': 'text/typescript; charset=utf-8',
	'.cts': 'text/typescript; charset=utf-8',
	'.tsx': 'text/typescript; charset=utf-8',
	'.vue': 'text/plain; charset=utf-8',
	'.html': 'text/html; charset=utf-8',
	'.htm': 'text/html; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.scss': 'text/plain; charset=utf-8',
	'.less': 'text/plain; charset=utf-8',
	'.xml': 'application/xml; charset=utf-8',
	// SVG 强制归为 file，避免浏览器内联脚本 XSS 或视觉模型拒收
	'.svg': 'image/svg+xml',
	'.yml': 'text/yaml; charset=utf-8',
	'.yaml': 'text/yaml; charset=utf-8',
	'.toml': 'text/plain; charset=utf-8',
	'.csv': 'text/csv; charset=utf-8',
	'.tsv': 'text/tab-separated-values; charset=utf-8',
	'.sh': 'text/x-shellscript; charset=utf-8',
	'.py': 'text/x-python; charset=utf-8',
	'.java': 'text/x-java-source; charset=utf-8',
	'.go': 'text/plain; charset=utf-8',
	'.rs': 'text/plain; charset=utf-8',
	'.sql': 'text/plain; charset=utf-8',
	'.diff': 'text/x-diff; charset=utf-8',
	'.patch': 'text/x-diff; charset=utf-8',
	'.pdf': 'application/pdf',
	'.zip': 'application/zip',
	'.gz': 'application/gzip',
	'.tar': 'application/x-tar',
	'.doc': 'application/msword',
	'.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	'.xls': 'application/vnd.ms-excel',
	'.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	'.ppt': 'application/vnd.ms-powerpoint',
	'.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

/** 仅通过文件头魔数识别可安全内联与传入多模态模型的位图格式 */
export function detectSafeImageMime(header: Buffer): string | null {
	// PNG: 89 50 4E 47 0D 0A 1A 0A
	if (
		header.length >= 8 &&
		header[0] === 0x89 &&
		header[1] === 0x50 &&
		header[2] === 0x4e &&
		header[3] === 0x47 &&
		header[4] === 0x0d &&
		header[5] === 0x0a &&
		header[6] === 0x1a &&
		header[7] === 0x0a
	) {
		return 'image/png'
	}
	// JPEG: FF D8 FF
	if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
		return 'image/jpeg'
	}
	// GIF: GIF87a / GIF89a
	if (
		header.length >= 6 &&
		header.subarray(0, 4).toString('ascii') === 'GIF8' &&
		(header[4] === 0x37 || header[4] === 0x39) &&
		header[5] === 0x61
	) {
		return 'image/gif'
	}
	// WEBP: RIFF????WEBP
	if (
		header.length >= 12 &&
		header.subarray(0, 4).toString('ascii') === 'RIFF' &&
		header.subarray(8, 12).toString('ascii') === 'WEBP'
	) {
		return 'image/webp'
	}
	return null
}

function resolveFileMimeByExt(fileName: string): string {
	const ext = extname(fileName).toLowerCase()
	return NON_IMAGE_MIME_BY_EXT[ext] ?? DEFAULT_BINARY_MIME
}

function assertAttachmentId(attachmentId: string): void {
	try {
		assertSafeSegment(attachmentId, 'attachment id')
	} catch (error) {
		if (error instanceof PathError) {
			throw new FileServiceError('INVALID_PATH', error.message)
		}
		throw error
	}
}

export type SaveWorkspaceUploadRequest = {
	usersRoot: string
	userId: string
	workspaceId: string
	attachmentId: string
	fileName: string
	stream: NodeJS.ReadableStream
	maxBytes: number
}

export type DeleteWorkspaceUploadRequest = {
	usersRoot: string
	userId: string
	workspaceId: string
	attachmentId: string
}

async function writeStreamWithLimit(
	stream: NodeJS.ReadableStream,
	tmpPath: string,
	maxBytes: number,
): Promise<{ size: number; sha256: string; header: Buffer }> {
	const hash = createHash('sha256')
	const headerChunks: Buffer[] = []
	let headerLen = 0
	let size = 0

	const writer = createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 })
	const writerErrorPromise = new Promise<never>((_, reject) => {
		writer.once('error', reject)
	})

	try {
		for await (const rawChunk of stream) {
			const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk)
			size += chunk.length
			if (size > maxBytes) {
				throw new FileServiceError('FILE_TOO_LARGE', `file exceeds maximum size of ${maxBytes} bytes`)
			}

			hash.update(chunk)
			if (headerLen < 32) {
				const slice = chunk.subarray(0, 32 - headerLen)
				headerChunks.push(slice)
				headerLen += slice.length
			}

			if (!writer.write(chunk)) {
				await Promise.race([
					new Promise<void>((resolve) => writer.once('drain', resolve)),
					writerErrorPromise,
				])
			}
		}

		await new Promise<void>((resolve, reject) => {
			writer.end((err?: Error | null) => {
				if (err) {
					reject(err)
				} else {
					resolve()
				}
			})
		})

		return {
			size,
			sha256: hash.digest('hex'),
			header: Buffer.concat(headerChunks),
		}
	} catch (error) {
		writer.destroy()
		throw error
	}
}

/** 流式写入附件到 `<workspace>/.xiaoli/uploads/<attachmentId>/<safeName>` */
export async function saveWorkspaceUpload(
	req: SaveWorkspaceUploadRequest,
): Promise<UploadedWorkspaceAttachment> {
	assertAttachmentId(req.attachmentId)
	const safeName = sanitizeUploadFileName(req.fileName)
	const { dotXiaoliDir, uploadsDir } = await resolveWorkspaceUploadsDir(
		req.usersRoot,
		req.userId,
		req.workspaceId,
	)

	await mkdir(dotXiaoliDir, { recursive: true, mode: 0o755 })
	await mkdir(uploadsDir, { recursive: true, mode: 0o755 })

	const attachmentDir = join(uploadsDir, req.attachmentId)
	await mkdir(attachmentDir, { recursive: false, mode: 0o755 })

	const tmpPath = join(attachmentDir, `.tmp-${randomUUID()}`)
	const finalPath = join(attachmentDir, safeName)

	try {
		const { size, sha256, header } = await writeStreamWithLimit(req.stream, tmpPath, req.maxBytes)
		const detectedImageMime = detectSafeImageMime(header)
		const kind = detectedImageMime ? 'image' : 'file'
		const mime = detectedImageMime ?? resolveFileMimeByExt(safeName)

		// 当前 sudo 开发容器的 provision 为占位脚本，暂以 0644 落盘（用户根目录 0750 已保证跨用户隔离）
		await chmod(tmpPath, 0o644)
		await rename(tmpPath, finalPath)

		return {
			id: req.attachmentId,
			name: safeName,
			path: `.xiaoli/uploads/${req.attachmentId}/${safeName}`,
			mime,
			size,
			kind,
			sha256,
		}
	} catch (error) {
		await rm(attachmentDir, { recursive: true, force: true }).catch(() => undefined)
		throw error
	}
}

/** 删除指定草稿附件目录（仅限 `.xiaoli/uploads/<attachmentId>`） */
export async function deleteWorkspaceUpload(
	req: DeleteWorkspaceUploadRequest,
): Promise<boolean> {
	assertAttachmentId(req.attachmentId)
	const { uploadsDir, uploadsExists } = await resolveWorkspaceUploadsDir(
		req.usersRoot,
		req.userId,
		req.workspaceId,
	)
	if (!uploadsExists) {
		return false
	}

	const attachmentDir = join(uploadsDir, req.attachmentId)
	if (!isWithinRoot(attachmentDir, uploadsDir) || attachmentDir === uploadsDir) {
		throw new FileServiceError('PATH_ESCAPED', 'attachment directory escapes uploads root')
	}

	try {
		const info = await lstat(attachmentDir)
		if (info.isSymbolicLink()) {
			throw new FileServiceError('PATH_ESCAPED', 'attachment directory cannot be a symbolic link')
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return false
		}
		throw error
	}

	await rm(attachmentDir, { recursive: true, force: true })
	return true
}
