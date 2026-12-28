// 只读 Workspace 文件访问服务：列目录、内容预览（文本/图片/二进制嗅探）、原始文件流
import { type ReadStream } from 'node:fs'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { WorkspaceDirListing, WorkspaceFileContent, WorkspaceFileEntry } from '../protocol/protocol.ts'
import { FileServiceError } from './errors.ts'
import { isWithinRoot, resolveWorkspaceTarget } from './workspace-path.ts'

/** 文本预览上限：1 MiB */
export const MAX_TEXT_PREVIEW_BYTES = 1024 * 1024
/** 二进制嗅探采样字节数：8 KiB */
const BINARY_SNIFF_BYTES = 8 * 1024
/** 疑似控制字节比例阈值，超过即判定为二进制文件 */
const BINARY_CONTROL_RATIO_THRESHOLD = 0.1

const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.bmp': 'image/bmp',
	'.ico': 'image/x-icon',
}

const TEXT_MIME_BY_EXT: Readonly<Record<string, string>> = {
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
	// SVG 作为文本预览以避免内联脚本 XSS
	'.svg': 'image/svg+xml',
	'.yml': 'text/yaml; charset=utf-8',
	'.yaml': 'text/yaml; charset=utf-8',
	'.toml': 'text/plain; charset=utf-8',
	'.ini': 'text/plain; charset=utf-8',
	'.conf': 'text/plain; charset=utf-8',
	'.env': 'text/plain; charset=utf-8',
	'.sh': 'text/x-shellscript; charset=utf-8',
	'.bash': 'text/x-shellscript; charset=utf-8',
	'.zsh': 'text/x-shellscript; charset=utf-8',
	'.py': 'text/x-python; charset=utf-8',
	'.java': 'text/x-java-source; charset=utf-8',
	'.go': 'text/plain; charset=utf-8',
	'.rs': 'text/plain; charset=utf-8',
	'.sql': 'text/plain; charset=utf-8',
	'.csv': 'text/csv; charset=utf-8',
	'.diff': 'text/x-diff; charset=utf-8',
	'.patch': 'text/x-diff; charset=utf-8',
}

function getFileMime(fileName: string): { mime: string; isSafeInlineImage: boolean } {
	const ext = extname(fileName).toLowerCase()
	const imageMime = IMAGE_MIME_BY_EXT[ext]
	if (imageMime) {
		return { mime: imageMime, isSafeInlineImage: true }
	}
	const textMime = TEXT_MIME_BY_EXT[ext]
	if (textMime) {
		return { mime: textMime, isSafeInlineImage: false }
	}
	return { mime: 'application/octet-stream', isSafeInlineImage: false }
}

/** 采样判断字节切片是否更像是二进制内容 */
function looksLikeBinary(sample: Buffer): boolean {
	if (sample.length === 0) {
		return false
	}
	let suspicious = 0
	for (const byte of sample) {
		if (byte === 0) {
			return true
		}
		// 允许常见空白/换行控制符：\b(8), \t(9), \n(10), \v(11), \f(12), \r(13)
		if ((byte < 8) || (byte > 13 && byte < 32)) {
			suspicious += 1
		}
	}
	return suspicious / sample.length > BINARY_CONTROL_RATIO_THRESHOLD
}

function compareEntries(a: WorkspaceFileEntry, b: WorkspaceFileEntry): number {
	if (a.kind !== b.kind) {
		return a.kind === 'dir' ? -1 : 1
	}
	return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
}

export type WorkspaceFileRequest = {
	usersRoot: string
	userId: string
	workspaceId: string
	path?: string
}

export type ListWorkspaceDirRequest = WorkspaceFileRequest & {
	includeHidden: boolean
}

export type WorkspaceFileStreamResult = {
	stream: ReadStream
	size: number
	mime: string
	fileName: string
	mtimeMs: number
	isSafeInlineImage: boolean
}

/** 列举 workspace 指定目录（单层不递归），目录优先并按名称排序 */
export async function listWorkspaceDir(req: ListWorkspaceDirRequest): Promise<WorkspaceDirListing> {
	const target = await resolveWorkspaceTarget(req.usersRoot, req.userId, req.workspaceId, req.path)
	if (!target.rootExists) {
		return { path: '', exists: false, entries: [] }
	}

	const dirInfo = await stat(target.realPath)
	if (!dirInfo.isDirectory()) {
		throw new FileServiceError('NOT_A_DIRECTORY', `not a directory: ${target.relativePath}`)
	}

	const dirents = await readdir(target.realPath, { withFileTypes: true })
	const visible = req.includeHidden ? dirents : dirents.filter((entry) => !entry.name.startsWith('.'))

	const entries: WorkspaceFileEntry[] = []
	for (const entry of visible) {
		const fullPath = join(target.realPath, entry.name)
		let info: Awaited<ReturnType<typeof stat>>
		try {
			if (entry.isSymbolicLink()) {
				const linkTarget = await realpath(fullPath)
				if (!isWithinRoot(linkTarget, target.realRoot)) {
					continue
				}
				info = await stat(linkTarget)
			} else {
				info = await stat(fullPath)
			}
		} catch {
			// 损坏的软链接或读取权限瞬时异常时跳过该项，避免阻塞整目录展示
			continue
		}

		if (!info.isDirectory() && !info.isFile()) {
			continue
		}

		const isDir = info.isDirectory()
		entries.push({
			name: entry.name,
			path: target.relativePath ? `${target.relativePath}/${entry.name}` : entry.name,
			kind: isDir ? 'dir' : 'file',
			size: isDir ? 0 : info.size,
			mtimeMs: info.mtimeMs,
		})
	}

	entries.sort(compareEntries)

	return {
		path: target.relativePath,
		exists: true,
		entries,
	}
}

/** 读取 workspace 文件预览信息（自动区分图片、超大、二进制与 UTF-8 文本） */
export async function readWorkspaceFile(req: WorkspaceFileRequest): Promise<WorkspaceFileContent> {
	const target = await resolveWorkspaceTarget(req.usersRoot, req.userId, req.workspaceId, req.path)
	if (!target.relativePath) {
		throw new FileServiceError('NOT_A_FILE', 'path must refer to a file')
	}

	const info = await stat(target.realPath)
	if (!info.isFile()) {
		throw new FileServiceError('NOT_A_FILE', `not a regular file: ${target.relativePath}`)
	}

	const name = basename(target.realPath)
	const { mime, isSafeInlineImage } = getFileMime(name)
	if (isSafeInlineImage) {
		return {
			kind: 'image',
			path: target.relativePath,
			name,
			size: info.size,
			mtimeMs: info.mtimeMs,
			mime,
		}
	}

	if (info.size > MAX_TEXT_PREVIEW_BYTES) {
		return {
			kind: 'too_large',
			path: target.relativePath,
			name,
			size: info.size,
			mtimeMs: info.mtimeMs,
			mime,
		}
	}

	const buffer = Buffer.allocUnsafe(info.size)
	let bytesRead = 0
	if (info.size > 0) {
		const handle = await open(target.realPath, 'r')
		try {
			while (bytesRead < info.size) {
				const result = await handle.read(buffer, bytesRead, info.size - bytesRead, bytesRead)
				if (result.bytesRead === 0) {
					break
				}
				bytesRead += result.bytesRead
			}
		} finally {
			await handle.close()
		}
	}

	const data = bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead)
	const sample = data.subarray(0, Math.min(data.length, BINARY_SNIFF_BYTES))
	if (looksLikeBinary(sample)) {
		return {
			kind: 'binary',
			path: target.relativePath,
			name,
			size: info.size,
			mtimeMs: info.mtimeMs,
			mime,
		}
	}

	return {
		kind: 'text',
		path: target.relativePath,
		name,
		size: info.size,
		mtimeMs: info.mtimeMs,
		mime: mime === 'application/octet-stream' ? 'text/plain; charset=utf-8' : mime,
		content: data.toString('utf8'),
		truncated: false,
	}
}

/** 打开 workspace 文件只读流，供图片预览与下载复用 */
export async function openWorkspaceFileStream(req: WorkspaceFileRequest): Promise<WorkspaceFileStreamResult> {
	const target = await resolveWorkspaceTarget(req.usersRoot, req.userId, req.workspaceId, req.path)
	if (!target.relativePath) {
		throw new FileServiceError('NOT_A_FILE', 'path must refer to a file')
	}

	const info = await stat(target.realPath)
	if (!info.isFile()) {
		throw new FileServiceError('NOT_A_FILE', `not a regular file: ${target.relativePath}`)
	}

	const fileName = basename(target.realPath)
	const { mime, isSafeInlineImage } = getFileMime(fileName)
	const handle = await open(target.realPath, 'r')
	const stream = handle.createReadStream()
	stream.once('close', () => {
		void handle.close().catch(() => undefined)
	})

	return {
		stream,
		size: info.size,
		mime,
		fileName,
		mtimeMs: info.mtimeMs,
		isSafeInlineImage,
	}
}
