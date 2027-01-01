// Workspace 路径沙箱：严格限制所有文件访问在 <usersRoot>/<userId>/workspaces/<workspaceId> 内
import { lstat, realpath } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, normalize, resolve, sep } from 'node:path'
import { assertSafeSegment, assertUserId, PathError } from '../paths.ts'
import { FileServiceError } from './errors.ts'

export type ResolvedWorkspaceTarget = {
	workspaceRoot: string
	realRoot: string
	relativePath: string
	realPath: string
	rootExists: boolean
}

function assertWorkspaceIdentifiers(userId: string, workspaceId: string): void {
	try {
		assertUserId(userId)
		assertSafeSegment(workspaceId, 'workspace id')
	} catch (error) {
		if (error instanceof PathError) {
			throw new FileServiceError('INVALID_PATH', error.message)
		}
		throw error
	}
}

/** 规范化相对于 workspace 根目录的 POSIX 路径；根目录统一返回空串 */
export function normalizeWorkspaceRelativePath(raw?: string): string {
	if (!raw) {
		return ''
	}
	if (raw.includes('\0')) {
		throw new FileServiceError('INVALID_PATH', 'path contains null byte')
	}

	const trimmed = raw.trim()
	if (trimmed === '' || trimmed === '.' || trimmed === '/') {
		return ''
	}
	if (isAbsolute(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[A-Za-z]:/.test(trimmed)) {
		throw new FileServiceError('INVALID_PATH', 'absolute paths are not allowed')
	}

	const unified = trimmed.replaceAll('\\', '/')
	const segments = unified.split('/').filter((segment) => segment.length > 0 && segment !== '.')
	if (segments.some((segment) => segment === '..')) {
		throw new FileServiceError('INVALID_PATH', 'parent directory traversal is not allowed')
	}

	return segments.join('/')
}

/** 计算 workspace 根目录的规范绝对路径 */
export function resolveWorkspaceRoot(usersRoot: string, userId: string, workspaceId: string): string {
	assertWorkspaceIdentifiers(userId, workspaceId)
	return resolve(usersRoot, userId, 'workspaces', workspaceId)
}

/** 校验绝对路径是否仍在指定根目录之内（含根目录本身） */
export function isWithinRoot(target: string, root: string): boolean {
	return target === root || target.startsWith(root + sep)
}

function isNotFoundError(error: unknown): boolean {
	return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

/**
 * 解析并双重校验 workspace 内的目标路径：
 * 1. 词法层面校验不允许绝对路径与 `..` 逃逸；
 * 2. 真实路径（`realpath`）层面二次校验，防止符号链接逃逸到其它目录。
 */
export async function resolveWorkspaceTarget(
	usersRoot: string,
	userId: string,
	workspaceId: string,
	rawRelativePath?: string,
): Promise<ResolvedWorkspaceTarget> {
	const workspaceRoot = resolveWorkspaceRoot(usersRoot, userId, workspaceId)
	const relativePath = normalizeWorkspaceRelativePath(rawRelativePath)
	const lexicalTarget = relativePath ? resolve(normalize(join(workspaceRoot, relativePath))) : workspaceRoot

	if (!isWithinRoot(lexicalTarget, workspaceRoot)) {
		throw new FileServiceError('PATH_ESCAPED', 'path escapes workspace root')
	}

	let realRoot: string
	try {
		realRoot = await realpath(workspaceRoot)
	} catch (error) {
		if (isNotFoundError(error)) {
			if (relativePath === '') {
				return {
					workspaceRoot,
					realRoot: workspaceRoot,
					relativePath: '',
					realPath: workspaceRoot,
					rootExists: false,
				}
			}
			throw new FileServiceError('NOT_FOUND', `no such file or directory: ${relativePath}`)
		}
		throw error
	}

	let realPath: string
	try {
		realPath = await realpath(lexicalTarget)
	} catch (error) {
		if (isNotFoundError(error)) {
			throw new FileServiceError('NOT_FOUND', `no such file or directory: ${relativePath}`)
		}
		throw error
	}

	if (!isWithinRoot(realPath, realRoot)) {
		throw new FileServiceError('PATH_ESCAPED', 'symlink escapes workspace root')
	}

	return {
		workspaceRoot,
		realRoot,
		relativePath,
		realPath,
		rootExists: true,
	}
}

/** 清洗上传文件名：移除路径分隔符、控制符与 Bidi 覆盖字符，保留中文与扩展名 */
export function sanitizeUploadFileName(raw: string): string {
	const stripped = raw
		.replaceAll('\\', '/')
		.replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '')
	const base = basename(stripped)
		.replace(/^\.+/, '')
		.trim()

	if (!base) {
		return 'file'
	}

	const maxLen = 120
	if (base.length <= maxLen) {
		return base
	}

	const ext = extname(base)
	const safeExt = ext.length > 0 && ext.length <= 20 ? ext : ''
	const stemBudget = Math.max(1, maxLen - safeExt.length)
	return `${base.slice(0, stemBudget).trim() || 'file'}${safeExt}`
}

async function assertNotSymlinkIfExists(targetPath: string, label: string): Promise<boolean> {
	try {
		const info = await lstat(targetPath)
		if (info.isSymbolicLink()) {
			throw new FileServiceError('PATH_ESCAPED', `${label} cannot be a symbolic link`)
		}
		return true
	} catch (error) {
		if (isNotFoundError(error)) {
			return false
		}
		throw error
	}
}

/**
 * 校验并解析 `<workspaceRoot>/.xiaoli/uploads` 路径。
 * 拒绝 `.xiaoli` 或 `.xiaoli/uploads` 为符号链接，并确认真实路径落在 workspace 根目录内。
 */
export async function resolveWorkspaceUploadsDir(
	usersRoot: string,
	userId: string,
	workspaceId: string,
): Promise<{ realRoot: string; dotXiaoliDir: string; uploadsDir: string; uploadsExists: boolean }> {
	const workspaceRoot = resolveWorkspaceRoot(usersRoot, userId, workspaceId)
	let realRoot: string
	try {
		realRoot = await realpath(workspaceRoot)
	} catch (error) {
		if (isNotFoundError(error)) {
			throw new FileServiceError('NOT_FOUND', `workspace directory not found: ${workspaceId}`)
		}
		throw error
	}

	const dotXiaoliDir = join(realRoot, '.xiaoli')
	const uploadsDir = join(dotXiaoliDir, 'uploads')

	const dotExists = await assertNotSymlinkIfExists(dotXiaoliDir, '.xiaoli')
	if (dotExists) {
		const realDot = await realpath(dotXiaoliDir)
		if (!isWithinRoot(realDot, realRoot)) {
			throw new FileServiceError('PATH_ESCAPED', '.xiaoli escapes workspace root')
		}
	}

	let uploadsExists = false
	if (dotExists) {
		uploadsExists = await assertNotSymlinkIfExists(uploadsDir, '.xiaoli/uploads')
		if (uploadsExists) {
			const realUploads = await realpath(uploadsDir)
			if (!isWithinRoot(realUploads, realRoot)) {
				throw new FileServiceError('PATH_ESCAPED', '.xiaoli/uploads escapes workspace root')
			}
		}
	}

	return { realRoot, dotXiaoliDir, uploadsDir, uploadsExists }
}
