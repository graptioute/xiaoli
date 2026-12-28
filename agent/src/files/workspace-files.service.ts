// 只读 Workspace 文件访问服务：列目录、内容预览（文本/图片/二进制嗅探）、原始文件流
import { type ReadStream, type Stats } from 'node:fs'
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

/** 默认文本 MIME */
const DEFAULT_TEXT_MIME = 'text/plain; charset=utf-8'
/** 默认二进制 MIME */
const DEFAULT_BINARY_MIME = 'application/octet-stream'

/** 将「MIME -> 扩展名列表」分组表展开为「扩展名 -> MIME」查找表 */
function buildExtMimeMap(groups: Readonly<Record<string, readonly string[]>>): ReadonlyMap<string, string> {
	const map = new Map<string, string>()
	for (const [mime, exts] of Object.entries(groups)) {
		for (const ext of exts) {
			map.set(ext, mime)
		}
	}
	return map
}

const IMAGE_MIME_BY_EXT = buildExtMimeMap({
	'image/png': ['.png'],
	'image/jpeg': ['.jpg', '.jpeg'],
	'image/gif': ['.gif'],
	'image/webp': ['.webp'],
	'image/bmp': ['.bmp'],
	'image/x-icon': ['.ico'],
})

const TEXT_MIME_BY_EXT = buildExtMimeMap({
	[DEFAULT_TEXT_MIME]: [
		'.txt', '.log', '.vue', '.scss', '.less',
		'.toml', '.ini', '.conf', '.env', '.go', '.rs', '.sql',
	],
	'text/markdown; charset=utf-8': ['.md', '.markdown'],
	'application/json; charset=utf-8': ['.json', '.jsonc'],
	'application/x-ndjson; charset=utf-8': ['.jsonl'],
	'text/javascript; charset=utf-8': ['.js', '.mjs', '.cjs', '.jsx'],
	'text/typescript; charset=utf-8': ['.ts', '.mts', '.cts', '.tsx'],
	'text/html; charset=utf-8': ['.html', '.htm'],
	'text/css; charset=utf-8': ['.css'],
	'application/xml; charset=utf-8': ['.xml'],
	// SVG 作为文本预览以避免内联脚本 XSS
	'image/svg+xml': ['.svg'],
	'text/yaml; charset=utf-8': ['.yml', '.yaml'],
	'text/x-shellscript; charset=utf-8': ['.sh', '.bash', '.zsh'],
	'text/x-python; charset=utf-8': ['.py'],
	'text/x-java-source; charset=utf-8': ['.java'],
	'text/csv; charset=utf-8': ['.csv'],
	'text/x-diff; charset=utf-8': ['.diff', '.patch'],
})

function getFileMime(fileName: string): { mime: string; isSafeInlineImage: boolean } {
	const ext = extname(fileName).toLowerCase()
	const imageMime = IMAGE_MIME_BY_EXT.get(ext)
	if (imageMime) {
		return { mime: imageMime, isSafeInlineImage: true }
	}
	return { mime: TEXT_MIME_BY_EXT.get(ext) ?? DEFAULT_BINARY_MIME, isSafeInlineImage: false }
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

type ResolvedWorkspaceFile = {
	realPath: string
	path: string
	name: string
	size: number
	mtimeMs: number
	mime: string
	isSafeInlineImage: boolean
}

/** 解析并校验 workspace 内的普通文件，同时提取基础元信息与 MIME */
async function resolveWorkspaceFile(req: WorkspaceFileRequest): Promise<ResolvedWorkspaceFile> {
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
	return {
		realPath: target.realPath,
		path: target.relativePath,
		name,
		size: info.size,
		mtimeMs: info.mtimeMs,
		mime,
		isSafeInlineImage,
	}
}

/** 安全读取目录项 stat；损坏的软链接、越界软链接或瞬时权限异常返回 null */
async function statSafeDirEntry(
	fullPath: string,
	isSymlink: boolean,
	realRoot: string,
): Promise<Stats | null> {
	try {
		const resolvedPath = isSymlink ? await realpath(fullPath) : fullPath
		if (isSymlink && !isWithinRoot(resolvedPath, realRoot)) {
			return null
		}
		return await stat(resolvedPath)
	} catch {
		// 损坏的软链接或读取权限瞬时异常时跳过该项，避免阻塞整目录展示
		return null
	}
}

/** 按指定大小读取文件全部字节（处理短读与空文件） */
async function readFileBytes(realPath: string, size: number): Promise<Buffer> {
	if (size <= 0) {
		return Buffer.alloc(0)
	}

	const buffer = Buffer.allocUnsafe(size)
	let bytesRead = 0
	const handle = await open(realPath, 'r')
	try {
		while (bytesRead < size) {
			const result = await handle.read(buffer, bytesRead, size - bytesRead, bytesRead)
			if (result.bytesRead === 0) {
				break
			}
			bytesRead += result.bytesRead
		}
	} finally {
		await handle.close()
	}

	return bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead)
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
		const info = await statSafeDirEntry(
			join(target.realPath, entry.name),
			entry.isSymbolicLink(),
			target.realRoot,
		)
		if (!info) {
			continue
		}

		const isDir = info.isDirectory()
		if (!isDir && !info.isFile()) {
			continue
		}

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
	const file = await resolveWorkspaceFile(req)
	const meta = {
		path: file.path,
		name: file.name,
		size: file.size,
		mtimeMs: file.mtimeMs,
		mime: file.mime,
	}

	if (file.isSafeInlineImage) {
		return { kind: 'image', ...meta }
	}
	if (file.size > MAX_TEXT_PREVIEW_BYTES) {
		return { kind: 'too_large', ...meta }
	}

	const data = await readFileBytes(file.realPath, file.size)
	const sample = data.subarray(0, Math.min(data.length, BINARY_SNIFF_BYTES))
	if (looksLikeBinary(sample)) {
		return { kind: 'binary', ...meta }
	}

	return {
		kind: 'text',
		...meta,
		mime: file.mime === DEFAULT_BINARY_MIME ? DEFAULT_TEXT_MIME : file.mime,
		content: data.toString('utf8'),
		truncated: false,
	}
}

/** 打开 workspace 文件只读流，供图片预览与下载复用 */
export async function openWorkspaceFileStream(req: WorkspaceFileRequest): Promise<WorkspaceFileStreamResult> {
	const file = await resolveWorkspaceFile(req)
	const handle = await open(file.realPath, 'r')
	const stream = handle.createReadStream()
	stream.once('close', () => {
		void handle.close().catch(() => undefined)
	})

	return {
		stream,
		size: file.size,
		mime: file.mime,
		fileName: file.name,
		mtimeMs: file.mtimeMs,
		isSafeInlineImage: file.isSafeInlineImage,
	}
}
