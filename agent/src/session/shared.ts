// session 模块跨侧共享的纯工具方法与错误文案常量（不依赖 pi SDK 或进程状态）

/** 工具参数与结果摘要的最大字符数 */
export const DEFAULT_SUMMARIZE_LIMIT = 2048

/** 输出达到 max_tokens 限制时的统一错误文案（实时流与历史解析共用） */
export const LENGTH_TRUNCATED_ERROR_MESSAGE = '输出达到最大 token 限制，回复被截断'

/** 模型调用失败且无具体 errorMessage 时的兜底文案（实时流与历史解析共用） */
export const DEFAULT_MODEL_ERROR_MESSAGE = '模型调用失败'

/** 把工具参数或结果截断成可传输的摘要，避免超大输出塞满事件流或前端内存 */
export function summarizeValue(value: unknown, limit = DEFAULT_SUMMARIZE_LIMIT): string | null {
	if (value === undefined || value === null) {
		return null
	}
	let text: string
	try {
		text = typeof value === 'string' ? value : JSON.stringify(value)
	} catch {
		return '[unserializable]'
	}
	return text.length > limit ? text.slice(0, limit) + '…' : text
}
