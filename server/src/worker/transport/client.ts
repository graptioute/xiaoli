import { AppError, Errors } from '../../lib/errors.ts'
import type {
	AgentSessionMessagesResponse,
	AgentStatusResponse,
	EnsureSessionBody,
	EnsureSessionResponse
} from '../../protocol/protocol.ts'


/**
 * Worker Agent 控制面 HTTP 客户端。
 * 统一附带 Bearer `joinToken` 鉴权头，并将 HTTP 404 映射为 `Errors.notFound`、
 * 网络异常与其他非 2xx 响应映射为 `AppError(502)`。
 */
export class AgentClient {
	private readonly baseUrl: string
	private readonly joinToken: string | null

	constructor(baseUrl: string, joinToken: string | null) {
		this.baseUrl = baseUrl.replace(/\/+$/, '')
		this.joinToken = joinToken
	}

	/** 确保指定会话的 Worker 子进程已启动就绪（已存在则复用并标记 `reused: true`）。 */
	ensureSession(body: EnsureSessionBody): Promise<EnsureSessionResponse> {
		return this.request<EnsureSessionResponse>('POST', '/sessions', body)
	}

	/** 获取 Agent 当前负载及所有活跃会话摘要，供健康巡检与断线自动重挂使用。 */
	getStatus(): Promise<AgentStatusResponse> {
		return this.request<AgentStatusResponse>('GET', '/agent/status')
	}

	/** 拉取指定会话 JSONL 文件中的分页历史消息。 */
	getSessionMessages(params: {
		sessionId: string,
		userId: string,
		workspaceId: string,
		sessionFile?: string | null,
		limit?: number,
		before?: string
	}): Promise<AgentSessionMessagesResponse> {
		const qs = new URLSearchParams({
			user_id: params.userId,
			workspace_id: params.workspaceId
		})
		if (params.sessionFile) {
			qs.set('session_file', params.sessionFile)
		}
		if (params.limit !== undefined) {
			qs.set('limit', String(params.limit))
		}
		if (params.before) {
			qs.set('before', params.before)
		}
		return this.request<AgentSessionMessagesResponse>(
			'GET',
			`/sessions/${encodeURIComponent(params.sessionId)}/messages?${qs.toString()}`
		)
	}

	private headers() {
		const h: Record<string, string> = { 'content-type': 'application/json' }

		if (this.joinToken) {
			h['authorization'] = `Bearer ${this.joinToken}`
		}

		return h
	}

	private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
		let res: Response
		try {
			res = await fetch(`${this.baseUrl}${path}`, {
				method,
				headers: this.headers(),
				body: body === undefined ? undefined : JSON.stringify(body)
			})
		} catch (err) {
			throw new AppError(502, 'internal_error', `Worker agent unreachable: ${(err as Error).message}`)
		}

		if (!res.ok) {
			const text = await res.text().catch(() => '')
			// 单独把 HTTP 404 映射为 Errors.notFound，便于 syncLiveModel 等调用方按“进程未运行”分支处理
			if (res.status === 404) {
				throw Errors.notFound('Worker session not running')
			}

			throw new AppError(502, 'internal_error', `Worker agent error (${res.status}): ${text}`)
		}

		return (await res.json()) as T
	}

}
