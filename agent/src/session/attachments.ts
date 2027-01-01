// 附件元数据序列化与历史还原纯函数（同时供 proc-runtime 与 history/parser 复用）
import type { MessageAttachment } from '../protocol/protocol.ts'

export const ATTACHMENTS_OPEN_TAG = '<xiaoli-attachments version="1">'
export const ATTACHMENTS_CLOSE_TAG = '</xiaoli-attachments>'
export const UPLOADS_PREFIX = '.xiaoli/uploads/'
export const MAX_PROMPT_IMAGES = 5
export const MAX_PROMPT_IMAGE_BYTES = 10 * 1024 * 1024

/** 判断附件路径是否位于 `.xiaoli/uploads/` 之下且无目录穿越片段 */
export function isValidAttachmentPath(rawPath: string): boolean {
	if (!rawPath || rawPath.includes('\0') || rawPath.includes('\\')) {
		return false
	}
	if (!rawPath.startsWith(UPLOADS_PREFIX)) {
		return false
	}
	const rest = rawPath.slice(UPLOADS_PREFIX.length)
	if (!rest) {
		return false
	}
	const segments = rest.split('/')
	if (segments.length < 2) {
		return false
	}
	return segments.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
}

/** 校验单条附件元数据是否合法 */
export function isValidMessageAttachment(value: unknown): value is MessageAttachment {
	if (typeof value !== 'object' || value === null) {
		return false
	}
	const item = value as Partial<MessageAttachment>
	return (
		typeof item.id === 'string' &&
		item.id.trim().length > 0 &&
		typeof item.name === 'string' &&
		item.name.trim().length > 0 &&
		typeof item.path === 'string' &&
		isValidAttachmentPath(item.path) &&
		typeof item.mime === 'string' &&
		item.mime.trim().length > 0 &&
		typeof item.size === 'number' &&
		Number.isFinite(item.size) &&
		item.size >= 0 &&
		(item.kind === 'image' || item.kind === 'file')
	)
}

/** 将用户正文与附件元数据序列化为写入 pi JSONL 的用户消息文本 */
export function formatPromptWithAttachments(
	text: string,
	attachments?: readonly MessageAttachment[],
): string {
	if (!attachments || attachments.length === 0) {
		return text
	}
	const block = `${ATTACHMENTS_OPEN_TAG}\n${JSON.stringify(attachments)}\n${ATTACHMENTS_CLOSE_TAG}`
	return text.length > 0 ? `${text}\n\n${block}` : block
}

/**
 * 从 JSONL 的 user 文本末尾剥离合法的 `<xiaoli-attachments version="1">` 元数据块。
 * 若标签不合法、JSON 解析失败或包含非法路径，则原样返回文本，不误删用户输入。
 */
export function extractAttachmentsFromUserText(
	rawText: string,
): { text: string; attachments?: MessageAttachment[] } {
	if (!rawText.endsWith(ATTACHMENTS_CLOSE_TAG)) {
		return { text: rawText }
	}
	const openIdx = rawText.lastIndexOf(ATTACHMENTS_OPEN_TAG)
	if (openIdx === -1) {
		return { text: rawText }
	}
	const beforeBlock = rawText.slice(0, openIdx)
	if (beforeBlock.length > 0 && !beforeBlock.endsWith('\n\n')) {
		return { text: rawText }
	}

	const innerStart = openIdx + ATTACHMENTS_OPEN_TAG.length
	const innerEnd = rawText.length - ATTACHMENTS_CLOSE_TAG.length
	const inner = rawText.slice(innerStart, innerEnd)
	if (!inner.startsWith('\n') || !inner.endsWith('\n')) {
		return { text: rawText }
	}

	let parsed: unknown
	try {
		parsed = JSON.parse(inner.slice(1, -1))
	} catch {
		return { text: rawText }
	}

	if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(isValidMessageAttachment)) {
		return { text: rawText }
	}

	const text = beforeBlock.length > 0 ? beforeBlock.slice(0, -2) : ''
	return { text, attachments: parsed }
}
