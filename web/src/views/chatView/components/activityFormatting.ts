import type { Component } from 'vue'
import {
	FilePenLineIcon,
	FilePlusIcon,
	FileTextIcon,
	FolderOpenIcon,
	SearchIcon,
	TerminalIcon,
	WrenchIcon
} from '@lucide/vue'
import type { AssistantPart, ToolCallPart } from '@/api/types.ts'

export type ActivityPart =
	| Extract<AssistantPart, { type: 'thinking' }>
	| Extract<AssistantPart, { type: 'tool' }>

export type ToolCategory = 'read' | 'bash' | 'write' | 'search' | 'other'

export type ToolMeta = {
	icon: Component
	label: string
	category: ToolCategory
	categoryPhrase: string
	runningPhrase: string
}

export type ToolSummary = {
	text: string
	isPath: boolean
}

export type CommandToken = {
	text: string
	kind: 'command' | 'flag' | 'string' | 'operator' | 'plain'
}

export type ToolHeaderTokens = {
	prefix: string
	tokens: CommandToken[]
}

export function normalizePath(value: string): string {
	return value.replace(/^\.\//, '')
}

export function singleLine(value: string): string {
	return value.replace(/\s+/g, ' ').trim()
}

export function previewSingleLine(value: string, maxChars = 320): string {
	let start = 0
	while (start < value.length && /\s/.test(value[start] ?? '')) {
		start += 1
	}
	if (start >= value.length) return ''
	return value.slice(start, start + maxChars).replace(/\s+/g, ' ').trim()
}

export function getStringField(obj: Record<string, unknown>, keys: string[]): string | null {
	for (const key of keys) {
		const val = obj[key]
		if (typeof val === 'string') {
			const cleaned = singleLine(val)
			if (cleaned) return cleaned
		}
	}
	return null
}

const FALLBACK_ARG_FIELDS = [
	'path',
	'file_path',
	'filePath',
	'command',
	'cmd',
	'description',
	'pattern',
	'query',
	'url'
] as const

const FALLBACK_ARG_PATTERNS = FALLBACK_ARG_FIELDS.map((key) => ({
	key,
	closedRe: new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`),
	truncatedRe: new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)`)
}))

function decodeJsonStringFragment(raw: string): string {
	try {
		return JSON.parse(`"${raw}"`) as string
	} catch {
		return raw
			.replace(/\\n/g, '\n')
			.replace(/\\r/g, '\r')
			.replace(/\\t/g, '\t')
			.replace(/\\"/g, '"')
			.replace(/\\\\/g, '\\')
	}
}

export function asArgsRecord(args: unknown): Record<string, unknown> | null {
	if (args && typeof args === 'object' && !Array.isArray(args)) {
		return args as Record<string, unknown>
	}
	if (typeof args !== 'string') return null

	const trimmed = args.trim()
	if (!trimmed.startsWith('{')) return null

	try {
		const parsed: unknown = JSON.parse(trimmed)
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>
		}
	} catch {
		// Likely truncated at 2048 chars by backend summarizeValue; extract known string fields.
	}

	const extracted: Record<string, unknown> = {}
	for (const { key, closedRe, truncatedRe } of FALLBACK_ARG_PATTERNS) {
		const closedMatch = closedRe.exec(trimmed)
		if (closedMatch?.[1] !== undefined) {
			extracted[key] = decodeJsonStringFragment(closedMatch[1])
			continue
		}
		const truncatedMatch = truncatedRe.exec(trimmed)
		if (truncatedMatch?.[1] !== undefined) {
			const value = decodeJsonStringFragment(truncatedMatch[1])
			extracted[key] = value.endsWith('…') ? value : `${value}…`
		}
	}
	return Object.keys(extracted).length > 0 ? extracted : null
}

export function getToolMeta(name: string): ToolMeta {
	switch (name.toLowerCase()) {
		case 'read':
			return {
				icon: FileTextIcon,
				label: '读取',
				category: 'read',
				categoryPhrase: '读取文件',
				runningPhrase: '正在读取文件'
			}
		case 'bash':
		case 'powershell':
			return {
				icon: TerminalIcon,
				label: '命令',
				category: 'bash',
				categoryPhrase: '执行命令',
				runningPhrase: '正在执行命令'
			}
		case 'edit':
			return {
				icon: FilePenLineIcon,
				label: '编辑',
				category: 'write',
				categoryPhrase: '修改文件',
				runningPhrase: '正在修改文件'
			}
		case 'write':
			return {
				icon: FilePlusIcon,
				label: '写入',
				category: 'write',
				categoryPhrase: '修改文件',
				runningPhrase: '正在写入文件'
			}
		case 'grep':
			return {
				icon: SearchIcon,
				label: '搜索',
				category: 'search',
				categoryPhrase: '搜索代码',
				runningPhrase: '正在搜索代码'
			}
		case 'find':
			return {
				icon: SearchIcon,
				label: '查找',
				category: 'search',
				categoryPhrase: '搜索代码',
				runningPhrase: '正在查找文件'
			}
		case 'ls':
			return {
				icon: FolderOpenIcon,
				label: '目录',
				category: 'search',
				categoryPhrase: '查看目录',
				runningPhrase: '正在查看目录'
			}
		default:
			return {
				icon: WrenchIcon,
				label: name,
				category: 'other',
				categoryPhrase: '调用工具',
				runningPhrase: `正在调用 ${name}`
			}
	}
}

export function extractToolSummary(
	part: ToolCallPart,
	parsedArgs?: Record<string, unknown> | null
): ToolSummary {
	const lower = part.name.toLowerCase()
	const rec = parsedArgs !== undefined ? parsedArgs : asArgsRecord(part.args)
	if (!rec) {
		if (typeof part.args === 'string') {
			const cleaned = singleLine(part.args)
			if (cleaned) return { text: cleaned, isPath: false }
		}
		return { text: '', isPath: false }
	}

	if (lower === 'read' || lower === 'edit' || lower === 'write') {
		const p = getStringField(rec, ['path', 'file_path', 'filePath'])
		return p ? { text: normalizePath(p), isPath: true } : { text: '', isPath: false }
	}

	if (lower === 'bash' || lower === 'powershell') {
		const desc = getStringField(rec, ['description'])
		if (desc) return { text: desc, isPath: false }
		const cmd = getStringField(rec, ['command', 'cmd'])
		return cmd ? { text: cmd, isPath: false } : { text: '', isPath: false }
	}

	if (lower === 'grep' || lower === 'find') {
		const pattern = getStringField(rec, ['pattern'])
		const path = getStringField(rec, ['path'])
		if (pattern && path) {
			return { text: `${pattern} in ${normalizePath(path)}`, isPath: false }
		}
		if (pattern) return { text: pattern, isPath: false }
		if (path) return { text: normalizePath(path), isPath: true }
		return { text: '', isPath: false }
	}

	if (lower === 'ls') {
		const p = getStringField(rec, ['path'])
		return { text: p ? normalizePath(p) : '.', isPath: true }
	}

	const preferred = getStringField(rec, [
		'description',
		'path',
		'file_path',
		'command',
		'query',
		'pattern',
		'url'
	])
	if (preferred) {
		return { text: preferred, isPath: false }
	}

	for (const val of Object.values(rec)) {
		if (typeof val === 'string') {
			const cleaned = singleLine(val)
			if (cleaned) return { text: cleaned, isPath: false }
		}
	}
	return { text: '', isPath: false }
}

export function formatDuration(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)}ms`
	const seconds = ms / 1000
	if (seconds < 60) return `${seconds.toFixed(1).replace(/\.0$/, '')}s`
	const totalSec = Math.round(seconds)
	return `${Math.floor(totalSec / 60)}m ${totalSec % 60}s`
}

export function formatSecondsDuration(seconds: number): string {
	if (seconds < 60) return `${seconds}s`
	const mins = Math.floor(seconds / 60)
	const secs = seconds % 60
	return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
}

function extractContentArrayText(content: unknown): string | null {
	if (!Array.isArray(content)) return null
	const chunks: string[] = []
	for (const item of content) {
		if (
			item &&
			typeof item === 'object' &&
			(item as { type?: unknown }).type === 'text' &&
			typeof (item as { text?: unknown }).text === 'string'
		) {
			chunks.push((item as { text: string }).text)
		}
	}
	return chunks.length > 0 ? chunks.join('\n') : null
}

export function extractResultText(value: unknown): string {
	if (value === null || value === undefined) return ''
	if (typeof value === 'object') {
		const fromContent = extractContentArrayText((value as { content?: unknown }).content)
		if (fromContent !== null) return fromContent
		return formatJson(value)
	}
	if (typeof value !== 'string') return String(value)

	const trimmed = value.trim()
	if (!trimmed) return ''

	if (trimmed.startsWith('{')) {
		try {
			const parsed: unknown = JSON.parse(trimmed)
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				const fromContent = extractContentArrayText((parsed as { content?: unknown }).content)
				if (fromContent !== null) return fromContent
				return JSON.stringify(parsed, null, 2)
			}
		} catch {
			if (trimmed.startsWith('{"content":')) {
				const marker = '"text":"'
				const idx = trimmed.indexOf(marker)
				if (idx !== -1) {
					let raw = trimmed.slice(idx + marker.length)
					const hasEllipsis = raw.endsWith('…')
					if (hasEllipsis) {
						raw = raw.slice(0, -1)
					}
					// Strip trailing JSON structural quotes/brackets if present after truncation
					const decoded = raw
						.replace(/\\n/g, '\n')
						.replace(/\\r/g, '\r')
						.replace(/\\t/g, '\t')
						.replace(/\\"/g, '"')
						.replace(/\\\\/g, '\\')
					return hasEllipsis ? `${decoded}…` : decoded
				}
			}
		}
	}

	return value
}

export function formatJson(value: unknown): string {
	if (value === null || value === undefined) return ''
	if (typeof value === 'string') return value
	try {
		return JSON.stringify(value, null, 2)
	} catch {
		return String(value)
	}
}

export function formatToolResult(value: unknown, isError: boolean): string {
	const formatted = extractResultText(value)
	if (!formatted && isError) return '工具执行失败'
	return formatted
}

const SUBCOMMAND_CLIS = new Set([
	'git',
	'npm',
	'pnpm',
	'yarn',
	'npx',
	'bun',
	'docker',
	'kubectl',
	'cargo',
	'go'
])

export function tokenizeShellCommand(input: string): CommandToken[] {
	const tokens: CommandToken[] = []
	let i = 0
	let expectCommand = true
	let expectSubcommand = false

	while (i < input.length) {
		const ch = input[i] ?? ''

		// Preserve whitespace verbatim
		if (/\s/.test(ch)) {
			let j = i + 1
			while (j < input.length && /\s/.test(input[j] ?? '')) j += 1
			tokens.push({ text: input.slice(i, j), kind: 'plain' })
			i = j
			continue
		}

		// Operators / pipes / separators
		const two = input.slice(i, i + 2)
		if (two === '&&' || two === '||' || two === '>>') {
			tokens.push({ text: two, kind: 'operator' })
			i += 2
			expectCommand = true
			expectSubcommand = false
			continue
		}
		if (ch === '|' || ch === ';' || ch === '>' || ch === '<') {
			tokens.push({ text: ch, kind: 'operator' })
			i += 1
			expectCommand = true
			expectSubcommand = false
			continue
		}

		// Single-quoted string (no backslash escape in POSIX sh)
		if (ch === "'") {
			let j = i + 1
			while (j < input.length && input[j] !== "'") j += 1
			if (j < input.length) j += 1
			tokens.push({ text: input.slice(i, j), kind: 'string' })
			i = j
			expectCommand = false
			expectSubcommand = false
			continue
		}

		// Double-quoted string (supports backslash escapes)
		if (ch === '"') {
			let j = i + 1
			while (j < input.length) {
				if (input[j] === '\\' && j + 1 < input.length) {
					j += 2
					continue
				}
				if (input[j] === '"') {
					j += 1
					break
				}
				j += 1
			}
			tokens.push({ text: input.slice(i, j), kind: 'string' })
			i = j
			expectCommand = false
			expectSubcommand = false
			continue
		}

		// Regular word token
		let j = i
		while (j < input.length) {
			const c = input[j] ?? ''
			if (/\s/.test(c) || c === '|' || c === ';' || c === '>' || c === '<' || c === "'" || c === '"') {
				break
			}
			if ((c === '&' && input[j + 1] === '&') || (c === '|' && input[j + 1] === '|')) {
				break
			}
			j += 1
		}
		const word = input.slice(i, j)
		if (!word) {
			tokens.push({ text: ch, kind: 'plain' })
			i += 1
			continue
		}

		if (expectCommand) {
			tokens.push({ text: word, kind: 'command' })
			expectCommand = false
			expectSubcommand = SUBCOMMAND_CLIS.has(word)
		} else if (word.startsWith('-') && word !== '--') {
			tokens.push({ text: word, kind: 'flag' })
		} else if (expectSubcommand) {
			tokens.push({ text: word, kind: 'command' })
			expectSubcommand = false
		} else {
			tokens.push({ text: word, kind: 'plain' })
		}

		i = j
	}

	return tokens
}

export function tokenClass(kind: CommandToken['kind']): string {
	switch (kind) {
		case 'command':
			return 'text-rose-600 dark:text-rose-400'
		case 'flag':
			return 'text-amber-600 dark:text-amber-400'
		case 'string':
			return 'text-lime-700 dark:text-lime-400'
		case 'operator':
			return 'text-muted-foreground'
		case 'plain':
			return 'text-foreground'
	}
}

export function formatToolHeaderTokens(
	part: ToolCallPart,
	parsedArgs: Record<string, unknown> | null,
	workspaceName?: string | null
): ToolHeaderTokens {
	const lower = part.name.toLowerCase()
	const rec = parsedArgs

	if (lower === 'bash' || lower === 'powershell') {
		const prefix = `${workspaceName || part.name} $`
		const cmd = rec ? getStringField(rec, ['command', 'cmd']) : null
		const rawCmd =
			rec && typeof rec.command === 'string'
				? rec.command.trim()
				: rec && typeof rec.cmd === 'string'
					? rec.cmd.trim()
					: null
		const body = rawCmd || cmd || formatJson(part.args) || part.name
		return {
			prefix,
			tokens: tokenizeShellCommand(body)
		}
	}

	if (lower === 'read' && rec) {
		const p = getStringField(rec, ['path', 'file_path', 'filePath'])
		const pathText = p ? normalizePath(p) : formatJson(part.args)
		const extras: string[] = []
		if (typeof rec.offset === 'number') extras.push(`offset: ${rec.offset}`)
		if (typeof rec.limit === 'number') extras.push(`limit: ${rec.limit}`)
		const suffix = extras.length > 0 ? ` (${extras.join(', ')})` : ''
		const tokens: CommandToken[] = [{ text: pathText, kind: 'plain' }]
		if (suffix) tokens.push({ text: suffix, kind: 'operator' })
		return {
			prefix: 'read',
			tokens
		}
	}

	if ((lower === 'edit' || lower === 'write') && rec) {
		const p = getStringField(rec, ['path', 'file_path', 'filePath'])
		const pathText = p ? normalizePath(p) : formatJson(part.args)
		return {
			prefix: lower,
			tokens: [{ text: pathText, kind: 'plain' }]
		}
	}

	if ((lower === 'grep' || lower === 'find') && rec) {
		const pattern = getStringField(rec, ['pattern'])
		const path = getStringField(rec, ['path'])
		const glob = getStringField(rec, ['glob'])
		const tokens: CommandToken[] = []

		if (pattern) {
			tokens.push({ text: pattern, kind: 'string' })
		}
		if (path) {
			const normalized = normalizePath(path)
			if (tokens.length > 0) tokens.push({ text: ' ', kind: 'plain' })
			tokens.push({ text: 'in ', kind: 'operator' })
			tokens.push({ text: normalized, kind: 'plain' })
		}
		if (glob) {
			const globText = `(${glob})`
			if (tokens.length > 0) tokens.push({ text: ' ', kind: 'plain' })
			tokens.push({ text: globText, kind: 'operator' })
		}
		if (tokens.length === 0) {
			const fallback = formatJson(part.args)
			return {
				prefix: lower,
				tokens: [{ text: fallback, kind: 'plain' }]
			}
		}
		return {
			prefix: lower,
			tokens
		}
	}

	if (lower === 'ls' && rec) {
		const p = getStringField(rec, ['path'])
		const pathText = p ? normalizePath(p) : '.'
		return {
			prefix: 'ls',
			tokens: [{ text: pathText, kind: 'plain' }]
		}
	}

	const body = rec ? JSON.stringify(rec, null, 2) : formatJson(part.args)
	return {
		prefix: part.name,
		tokens: [{ text: body, kind: 'plain' }]
	}
}

export function stepKey(part: ActivityPart, idx: number): string {
	return part.type === 'tool' ? `tool:${part.callId}:${idx}` : `thinking:${idx}`
}
