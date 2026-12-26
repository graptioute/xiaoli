/** 首次加载及向上翻页时每页拉取的历史消息条数 */
export const DEFAULT_HISTORY_LIMIT = 10

/** 生成本地临时唯一 ID（优先使用 `crypto.randomUUID`，不可用时降级为时间戳与随机串组合） */
export function createId(): string {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID()
	}
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** 判断会话状态是否属于执行中（`running` 或 `starting`） */
export function isRunningStatus(status: string | null | undefined): boolean {
	return status === 'running' || status === 'starting'
}
