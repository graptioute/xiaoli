export type WorkspaceFileLinkTarget = {
	path: string
	lineStart?: number
	lineEnd?: number
}

const DISALLOWED_SCHEME_RE = /^(?:https?|mailto|tel|javascript|data|blob):/i
const RELATIVE_FILE_NAME_RE = /\.[a-z0-9]{1,12}$/i

function safeDecodeURIComponent(value: string): string {
	try {
		return decodeURIComponent(value)
	} catch {
		return value
	}
}

function parseLineSuffix(raw: string): { pathPart: string; lineStart?: number; lineEnd?: number } {
	const hashMatch = /^([^#]+)#L?(\d+)(?:-L?(\d+))?$/i.exec(raw)
	if (hashMatch) {
		const pathPart = hashMatch[1] ?? ''
		const start = Number.parseInt(hashMatch[2] ?? '', 10)
		const end = hashMatch[3] ? Number.parseInt(hashMatch[3], 10) : undefined
		if (Number.isFinite(start) && start > 0) {
			return {
				pathPart,
				lineStart: start,
				lineEnd: end && Number.isFinite(end) && end >= start ? end : undefined
			}
		}
	}

	const colonMatch = /^(.+):(\d+)(?:-(\d+))?$/.exec(raw)
	if (colonMatch) {
		const pathPart = colonMatch[1] ?? ''
		const start = Number.parseInt(colonMatch[2] ?? '', 10)
		const end = colonMatch[3] ? Number.parseInt(colonMatch[3], 10) : undefined
		// 避免把 Windows 盘符 `C:\foo` 或协议头误当成行号
		if (pathPart && !/^[A-Za-z]$/.test(pathPart) && Number.isFinite(start) && start > 0) {
			return {
				pathPart,
				lineStart: start,
				lineEnd: end && Number.isFinite(end) && end >= start ? end : undefined
			}
		}
	}

	const hashIndex = raw.indexOf('#')
	return { pathPart: hashIndex === -1 ? raw : raw.slice(0, hashIndex) }
}

function normalizeSafeRelativePath(rawPath: string): string | null {
	const decoded = safeDecodeURIComponent(rawPath).trim().replaceAll('\\', '/')
	if (!decoded || decoded.includes('\0')) {
		return null
	}

	const stripped = decoded.replace(/^\/+/, '').replace(/^(?:\.\/)+/, '')
	if (!stripped) {
		return null
	}

	const segments = stripped.split('/').filter((segment) => segment.length > 0 && segment !== '.')
	if (segments.length === 0 || segments.some((segment) => segment === '..')) {
		return null
	}

	return segments.join('/')
}

/**
 * 解析 Markdown 链接目标是否为可打开的 workspace 文件引用。
 * 支持：
 * - `workspace://src/App.vue#L10-L20`（推荐规范）
 * - `file:///srv/xiaoli/users/<uid>/workspaces/<wsId>/src/App.vue#L10`
 * - `./README.md#L12` 或 `src/App.vue:42`
 */
export function parseWorkspaceFileHref(rawHref: string): WorkspaceFileLinkTarget | null {
	const trimmed = rawHref.trim()
	if (!trimmed || trimmed.startsWith('#') || DISALLOWED_SCHEME_RE.test(trimmed)) {
		return null
	}

	const { pathPart, lineStart, lineEnd } = parseLineSuffix(trimmed)
	let candidate: string | null = null

	if (/^workspace:/i.test(pathPart)) {
		const rest = pathPart.replace(/^workspace:(?:\/\/)?/i, '')
		candidate = normalizeSafeRelativePath(rest)
	} else if (/^file:/i.test(pathPart)) {
		const rest = safeDecodeURIComponent(pathPart.replace(/^file:\/{0,3}/i, '')).replaceAll('\\', '/')
		const wsMarkerMatch = /(?:^|\/)workspaces\/[^/]+\/(.+)$/.exec(rest)
		if (wsMarkerMatch?.[1]) {
			candidate = normalizeSafeRelativePath(wsMarkerMatch[1])
		} else if (!rest.startsWith('/') && !/^[A-Za-z]:/.test(rest)) {
			// file:///etc/passwd 这种宿主机绝对路径无法映射到 workspace
			candidate = null
		}
	} else {
		const clean = pathPart.trim().replaceAll('\\', '/')
		const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(clean)
		const looksRelative =
			!clean.startsWith('/') &&
			!hasScheme &&
			(clean.includes('/') || RELATIVE_FILE_NAME_RE.test(clean))
		if (looksRelative) {
			candidate = normalizeSafeRelativePath(clean)
		}
	}

	if (!candidate) {
		return null
	}

	return {
		path: candidate,
		...(lineStart ? { lineStart } : {}),
		...(lineEnd && lineEnd !== lineStart ? { lineEnd } : {})
	}
}

/** 从 Markdown 容器的点击事件中提取 workspace 文件引用目标 */
export function extractWorkspaceFileLinkFromClick(event: MouseEvent): WorkspaceFileLinkTarget | null {
	const target = event.target as HTMLElement | null
	const link = target?.closest<HTMLAnchorElement>('a[data-workspace-file]')
	if (!link) {
		return null
	}

	const filePath = link.dataset.workspaceFile?.trim()
	if (!filePath) {
		return null
	}

	event.preventDefault()

	const rawStart = link.dataset.lineStart ? Number.parseInt(link.dataset.lineStart, 10) : Number.NaN
	const rawEnd = link.dataset.lineEnd ? Number.parseInt(link.dataset.lineEnd, 10) : Number.NaN
	const lineStart = Number.isFinite(rawStart) && rawStart > 0 ? rawStart : undefined
	const lineEnd =
		lineStart && Number.isFinite(rawEnd) && rawEnd > lineStart ? rawEnd : undefined

	return {
		path: filePath,
		...(lineStart ? { lineStart } : {}),
		...(lineEnd ? { lineEnd } : {})
	}
}
