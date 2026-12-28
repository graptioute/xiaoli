export const FILES_TAB_ID = 'files'

export type BreadcrumbSegment = {
	name: string
	path: string
}

export function makeFileTabId(path: string): string {
	return `file:${normalizeRelativePath(path)}`
}

export function normalizeRelativePath(raw: string): string {
	if (!raw) return ''
	const segments = raw
		.trim()
		.replaceAll('\\', '/')
		.split('/')
		.filter((segment) => segment.length > 0 && segment !== '.')
	return segments.join('/')
}

export function getFileName(path: string): string {
	const normalized = normalizeRelativePath(path)
	if (!normalized) return ''
	const index = normalized.lastIndexOf('/')
	return index === -1 ? normalized : normalized.slice(index + 1)
}

export function getParentPath(path: string): string {
	const normalized = normalizeRelativePath(path)
	if (!normalized) return ''
	const index = normalized.lastIndexOf('/')
	return index === -1 ? '' : normalized.slice(0, index)
}

export function splitBreadcrumbs(path: string): BreadcrumbSegment[] {
	const normalized = normalizeRelativePath(path)
	if (!normalized) return []

	const parts = normalized.split('/')
	const segments: BreadcrumbSegment[] = []
	let current = ''
	for (const part of parts) {
		current = current ? `${current}/${part}` : part
		segments.push({ name: part, path: current })
	}
	return segments
}

const LANGUAGE_BY_EXT: Readonly<Record<string, string>> = {
	'.ts': 'typescript',
	'.mts': 'typescript',
	'.cts': 'typescript',
	'.tsx': 'tsx',
	'.js': 'javascript',
	'.mjs': 'javascript',
	'.cjs': 'javascript',
	'.jsx': 'jsx',
	'.vue': 'vue',
	'.json': 'json',
	'.jsonc': 'json',
	'.jsonl': 'json',
	'.md': 'markdown',
	'.markdown': 'markdown',
	'.css': 'css',
	'.scss': 'css',
	'.less': 'css',
	'.html': 'html',
	'.htm': 'html',
	'.svg': 'html',
	'.xml': 'xml',
	'.yml': 'yaml',
	'.yaml': 'yaml',
	'.toml': 'toml',
	'.ini': 'ini',
	'.env': 'bash',
	'.sh': 'bash',
	'.bash': 'bash',
	'.zsh': 'bash',
	'.py': 'python',
	'.sql': 'sql',
	'.diff': 'diff',
	'.patch': 'diff',
}

const LANGUAGE_BY_FILENAME: Readonly<Record<string, string>> = {
	dockerfile: 'dockerfile',
	makefile: 'bash',
	'.gitignore': 'bash',
	'.editorconfig': 'ini',
	'.npmrc': 'ini',
}

export function detectCodeLanguage(fileName: string): string {
	const lower = fileName.trim().toLowerCase()
	if (!lower) return ''

	if (lower in LANGUAGE_BY_FILENAME) {
		return LANGUAGE_BY_FILENAME[lower]
	}
	if (lower.startsWith('.env.')) {
		return 'bash'
	}

	const dotIndex = lower.lastIndexOf('.')
	if (dotIndex === -1) return ''
	const ext = lower.slice(dotIndex)
	return LANGUAGE_BY_EXT[ext] ?? ''
}

export function isMarkdownFile(fileName: string): boolean {
	const lower = fileName.trim().toLowerCase()
	return lower.endsWith('.md') || lower.endsWith('.markdown')
}

export function formatFileSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return '—'
	if (bytes < 1024) return `${Math.round(bytes)} B`
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

/**
 * 为重名文件 Tab 生成最小可区分标题（例如 `server/package.json` 与 `web/package.json`）。
 * 唯一文件名直接显示 basename。
 */
export function disambiguateTabLabels(
	tabs: ReadonlyArray<{ id: string; path: string; name: string }>
): Record<string, string> {
	const labels: Record<string, string> = {}
	const groups = new Map<string, Array<{ id: string; path: string; name: string }>>()

	for (const tab of tabs) {
		const list = groups.get(tab.name) ?? []
		list.push(tab)
		groups.set(tab.name, list)
	}

	for (const [name, group] of groups) {
		if (group.length === 1) {
			labels[group[0].id] = name
			continue
		}

		const segmentsById = new Map<string, string[]>()
		for (const tab of group) {
			segmentsById.set(tab.id, normalizeRelativePath(tab.path).split('/'))
		}

		let depth = 2
		const maxDepth = Math.max(...group.map((tab) => segmentsById.get(tab.id)!.length))
		while (depth < maxDepth) {
			const candidates = new Set(
				group.map((tab) => segmentsById.get(tab.id)!.slice(-depth).join('/'))
			)
			if (candidates.size === group.length) {
				break
			}
			depth += 1
		}

		for (const tab of group) {
			labels[tab.id] = segmentsById.get(tab.id)!.slice(-depth).join('/')
		}
	}

	return labels
}

/** 关闭文件 Tab 后计算下一个应激活的 Tab：优先右侧邻居，其次左侧邻居，最后回到 Files。 */
export function resolveNextActiveTabAfterClose(
	openTabs: ReadonlyArray<{ id: string }>,
	closedTabId: string,
	currentActiveTabId: string
): string {
	if (currentActiveTabId !== closedTabId) {
		return currentActiveTabId
	}
	const index = openTabs.findIndex((tab) => tab.id === closedTabId)
	if (index === -1) {
		return FILES_TAB_ID
	}
	const right = openTabs[index + 1]
	if (right) return right.id
	const left = openTabs[index - 1]
	if (left) return left.id
	return FILES_TAB_ID
}
