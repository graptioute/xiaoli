// 纯函数：把 pi 会话 JSONL 解析并归并为平台 HistoryMessage 分页结果
// 支持沿活跃叶子分支还原（保留 compaction 之前历史）与 before 游标分页
import { migrateSessionEntries, parseSessionEntries, type SessionEntry } from '@earendil-works/pi-coding-agent'
import type {
	HistoryAssistantPart,
	HistoryMessage,
	HistoryToolCallPart,
	SessionMessagesResponse
} from '../../protocol/protocol.ts'
import { extractAttachmentsFromUserText } from '../attachments.ts'
import { DEFAULT_MODEL_ERROR_MESSAGE, LENGTH_TRUNCATED_ERROR_MESSAGE, summarizeValue } from '../shared.ts'

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 100

/** JSONL 历史解析与分页参数 */
export type ParseHistoryOptions = {
	limit?: number;
	before?: string;
	isLiveRunning?: boolean;
};

type ReducerState = {
	messages: HistoryMessage[];
	currentAssistant: HistoryMessage | null;
	toolByCallId: Map<string, HistoryToolCallPart>;
};

/** 从 user 或 toolResult 的 content 中提取纯文本 */
function extractTextContent(content: unknown): string {
	if (typeof content === 'string') {
		return content
	}
	if (!Array.isArray(content)) {
		return ''
	}
	const chunks: string[] = []

	type TextContent = { type?: unknown; text?: unknown }

	for (const block of content) {
		if (
			typeof block === 'object' &&
			block !== null &&
			(block as TextContent).type === 'text' &&
			typeof (block as TextContent).text === 'string'
		) {
			chunks.push((block as { text: string }).text)
		}
	}
	return chunks.join('\n')
}

/** 沿着最后一条树节点的 parentId 回溯到根，返回完整活跃分支（保留 compaction 之前历史） */
function collectActiveBranch(entries: ReturnType<typeof parseSessionEntries>): SessionEntry[] {
	const treeEntries: SessionEntry[] = []
	const byId = new Map<string, SessionEntry>()

	for (const entry of entries) {
		if (entry.type === 'session') {
			continue
		}
		treeEntries.push(entry)
		if (entry.id) {
			byId.set(entry.id, entry)
		}
	}

	const leaf = treeEntries[treeEntries.length - 1]
	if (!leaf) {
		return []
	}

	const path: SessionEntry[] = []
	const visited = new Set<string>()
	let current: SessionEntry | undefined = leaf

	// 从最后一条树节点回溯，自动跳过被放弃的兄弟分支；visited 防止损坏数据形成环
	while (current) {
		if (visited.has(current.id)) {
			break
		}
		visited.add(current.id)
		path.push(current)
		current = current.parentId ? byId.get(current.parentId) : undefined
	}

	path.reverse()
	return path
}

function clampLimit(raw?: number): number {
	if (raw === undefined || !Number.isFinite(raw)) {
		return DEFAULT_LIMIT
	}
	const int = Math.floor(raw)
	if (int < 1) {
		return 1
	}
	if (int > MAX_LIMIT) {
		return MAX_LIMIT
	}
	return int
}

function ensureAssistant(state: ReducerState, entry: SessionEntry): HistoryMessage {
	if (!state.currentAssistant) {
		state.currentAssistant = {
			id: entry.id,
			role: 'assistant',
			createdAt: entry.timestamp,
			parts: [],
		}
	}
	return state.currentAssistant
}

function finalizeAssistant(state: ReducerState, keepRunningTools: boolean): void {
	if (!state.currentAssistant) {
		return
	}
	const parts = state.currentAssistant.parts ?? []
	// 已结束轮次里未收到 toolResult 的 running 工具统一视为 error；仅末尾实时运行轮次保留 running
	if (!keepRunningTools) {
		for (const part of parts) {
			if (part.type === 'tool' && part.status === 'running') {
				part.status = 'error'
			}
		}
	}
	if (parts.length > 0 || state.currentAssistant.aborted) {
		state.messages.push(state.currentAssistant)
	}
	state.currentAssistant = null
	state.toolByCallId.clear()
}

function appendMergedTextPart(parts: HistoryAssistantPart[], type: 'thinking' | 'text', text: string): void {
	const tail = parts[parts.length - 1]
	if (tail && tail.type === type) {
		tail.text += text
	} else {
		parts.push({ type, text })
	}
}

function appendAssistantEntry(state: ReducerState, entry: SessionEntry, rawMsg: Record<string, unknown>): void {
	const assistant = ensureAssistant(state, entry)
	if (typeof rawMsg.provider === 'string' && rawMsg.provider.length > 0) {
		assistant.provider = rawMsg.provider
	}
	if (typeof rawMsg.model === 'string' && rawMsg.model.length > 0) {
		assistant.model = rawMsg.model
	}

	const parts = assistant.parts ?? (assistant.parts = [])
	const blocks = Array.isArray(rawMsg.content) ? rawMsg.content : []
	let hasToolCall = false

	for (const block of blocks) {
		if (typeof block !== 'object' || block === null) {
			continue
		}
		const b = block as Record<string, unknown>
		// 相邻的 thinking / text 片段合并为同一 part，toolCall 建索引供后续 toolResult 回填结果
		if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.length > 0) {
			appendMergedTextPart(parts, 'thinking', b.thinking)
			continue
		}
		if (b.type === 'text' && typeof b.text === 'string' && b.text.length > 0) {
			appendMergedTextPart(parts, 'text', b.text)
			continue
		}
		if (b.type === 'toolCall' && typeof b.id === 'string' && typeof b.name === 'string') {
			hasToolCall = true
			const toolPart: HistoryToolCallPart = {
				type: 'tool',
				callId: b.id,
				name: b.name,
				args: summarizeValue(b.arguments),
				status: 'running',
				durationMs: null,
				result: null,
			}
			parts.push(toolPart)
			state.toolByCallId.set(b.id, toolPart)
		}
	}

	if (rawMsg.stopReason === 'aborted') {
		assistant.aborted = true
	}
	if (rawMsg.stopReason === 'error') {
		const errText =
			typeof rawMsg.errorMessage === 'string' && rawMsg.errorMessage.trim().length > 0
				? rawMsg.errorMessage
				: DEFAULT_MODEL_ERROR_MESSAGE
		parts.push({ type: 'error', message: errText })
	}
	// 截断时若已产生 toolCall，后续可能自动恢复，不在历史中误标截断错误
	if (rawMsg.stopReason === 'length' && !hasToolCall) {
		parts.push({ type: 'error', message: LENGTH_TRUNCATED_ERROR_MESSAGE })
	}
}

function appendToolResultEntry(state: ReducerState, entry: SessionEntry, rawMsg: Record<string, unknown>): void {
	const assistant = ensureAssistant(state, entry)
	const parts = assistant.parts ?? (assistant.parts = [])
	const toolCallId = typeof rawMsg.toolCallId === 'string' ? rawMsg.toolCallId : ''
	const toolName = typeof rawMsg.toolName === 'string' ? rawMsg.toolName : 'tool'
	const rawText = extractTextContent(rawMsg.content)
	const summarized = rawText.length > 0 ? summarizeValue(rawText) : null
	const status = Boolean(rawMsg.isError) ? 'error' : 'done'

	const existing = toolCallId ? state.toolByCallId.get(toolCallId) : undefined
	if (existing) {
		existing.status = status
		existing.result = summarized
		return
	}
	parts.push({
		type: 'tool',
		callId: toolCallId || entry.id,
		name: toolName,
		args: null,
		status,
		durationMs: null,
		result: summarized,
	})
}

function reduceHistoryEntries(path: SessionEntry[], isLiveRunning: boolean): HistoryMessage[] {
	const state: ReducerState = {
		messages: [],
		currentAssistant: null,
		toolByCallId: new Map(),
	}

	for (const entry of path) {
		if (entry.type !== 'message') {
			continue
		}
		const rawMsg = entry.message as unknown as Record<string, unknown>
		const role = rawMsg.role
		if (role === 'system') {
			continue
		}
		if (role === 'user') {
			finalizeAssistant(state, false)
			const rawText = extractTextContent(rawMsg.content)
			const parsed = extractAttachmentsFromUserText(rawText)
			state.messages.push({
				id: entry.id,
				role: 'user',
				createdAt: entry.timestamp,
				text: parsed.text,
				...(parsed.attachments && parsed.attachments.length > 0 ? { attachments: parsed.attachments } : {}),
			})
			continue
		}
		if (role === 'assistant') {
			appendAssistantEntry(state, entry, rawMsg)
			continue
		}
		if (role === 'toolResult') {
			appendToolResultEntry(state, entry, rawMsg)
		}
	}

	finalizeAssistant(state, isLiveRunning)
	return state.messages
}

function paginateMessages(messages: HistoryMessage[], opts?: ParseHistoryOptions): SessionMessagesResponse {
	const limit = clampLimit(opts?.limit)
	let endIdx = messages.length
	// 游标在当前分支中不存在时直接返回空页，避免退回末尾导致前端重复或错位翻页
	if (opts?.before) {
		const idx = messages.findIndex((m) => m.id === opts.before)
		if (idx === -1) {
			return { messages: [], has_more: false, next_before: null }
		}
		endIdx = idx
	}

	const startIdx = Math.max(0, endIdx - limit)
	const page = messages.slice(startIdx, endIdx)
	const hasMore = startIdx > 0
	const first = page[0]
	return {
		messages: page,
		has_more: hasMore,
		next_before: hasMore && first ? first.id : null,
	}
}

/** 把 pi JSONL 文本解析并归并为平台 HistoryMessage 分页结果 */
export function parseHistoryMessages(
	content: string,
	opts?: ParseHistoryOptions,
): SessionMessagesResponse {
	if (!content.trim()) {
		return { messages: [], has_more: false, next_before: null }
	}

	const fileEntries = parseSessionEntries(content)
	migrateSessionEntries(fileEntries)
	const path = collectActiveBranch(fileEntries)
	const messages = reduceHistoryEntries(path, Boolean(opts?.isLiveRunning))
	return paginateMessages(messages, opts)
}
