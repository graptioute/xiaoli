import { Readable } from 'node:stream'
import { Errors } from '../../lib/errors.ts'
import type {
	AgentSessionMessagesResponse,
	AgentStatusResponse,
	EnsureSessionBody,
	EnsureSessionResponse,
	UploadedWorkspaceAttachment,
	WorkspaceDirListing,
	WorkspaceFileContent
} from '../../protocol/protocol.ts'

async function readAgentErrorMessage(res: Response): Promise<string> {
	const text = await res.text().catch(() => '')
	if (!text) {
		return res.statusText || 'Worker agent error'
	}
	try {
		const parsed = JSON.parse(text) as { error?: unknown; message?: unknown }
		if (typeof parsed.error === 'string' && parsed.error.length > 0) {
			return parsed.error
		}
		if (typeof parsed.message === 'string' && parsed.message.length > 0) {
			return parsed.message
		}
	} catch {
		// fall back to raw text
	}
	return text
}

async function mapFileErrorResponse(res: Response): Promise<Error> {
	const message = await readAgentErrorMessage(res)
	switch (res.status) {
		case 400:
			return Errors.badRequest(message)
		case 403:
			return Errors.forbidden(message)
		case 404:
			return Errors.notFound(message)
		case 413:
			return Errors.payloadTooLarge(message)
		default:
			return Errors.badGateway(`Worker agent error (${res.status}): ${message}`)
	}
}


/**
 * Worker Agent 控制面 HTTP 客户端。
 * 统一附带 Bearer `joinToken` 鉴权头，并将 HTTP 404 映射为 `Errors.notFound`、
 * 网络异常与其他非 2xx 响应映射为 `Errors.badGateway`。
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

	/** 列举指定 Workspace 下的目录项（单层不递归）。 */
	listWorkspaceFiles(params: {
		userId: string,
		workspaceId: string,
		path?: string,
		includeHidden?: boolean
	}): Promise<WorkspaceDirListing> {
		const qs = new URLSearchParams({ user_id: params.userId })
		if (params.path) {
			qs.set('path', params.path)
		}
		if (params.includeHidden) {
			qs.set('hidden', '1')
		}
		return this.fileRequest<WorkspaceDirListing>(
			`/workspaces/${encodeURIComponent(params.workspaceId)}/files?${qs.toString()}`
		)
	}

	/** 读取指定 Workspace 文件的预览元数据与内容。 */
	getWorkspaceFileContent(params: {
		userId: string,
		workspaceId: string,
		path: string
	}): Promise<WorkspaceFileContent> {
		const qs = new URLSearchParams({
			user_id: params.userId,
			path: params.path
		})
		return this.fileRequest<WorkspaceFileContent>(
			`/workspaces/${encodeURIComponent(params.workspaceId)}/files/content?${qs.toString()}`
		)
	}

	/** 拉取指定 Workspace 文件的原始响应流，供图片预览与文件下载使用。 */
	async fetchWorkspaceFileRaw(params: {
		userId: string,
		workspaceId: string,
		path: string,
		download?: boolean
	}): Promise<Response> {
		const qs = new URLSearchParams({
			user_id: params.userId,
			path: params.path
		})
		if (params.download) {
			qs.set('download', '1')
		}
		const path = `/workspaces/${encodeURIComponent(params.workspaceId)}/files/raw?${qs.toString()}`
		const res = await this.rawFetch('GET', path, this.authHeaders())
		if (!res.ok) {
			throw await mapFileErrorResponse(res)
		}
		return res
	}

	/** 流式上传附件到指定 Workspace 的 `.xiaoli/uploads/<attachmentId>/` 目录。 */
	async uploadWorkspaceFile(params: {
		userId: string,
		workspaceId: string,
		attachmentId: string,
		fileName: string,
		stream: NodeJS.ReadableStream
	}): Promise<UploadedWorkspaceAttachment> {
		const qs = new URLSearchParams({
			user_id: params.userId,
			filename: params.fileName
		})
		const path = `/workspaces/${encodeURIComponent(params.workspaceId)}/uploads/${encodeURIComponent(params.attachmentId)}?${qs.toString()}`
		let res: Response
		try {
			const webStream = Readable.toWeb(params.stream as Readable)
			const init: RequestInit & { duplex: 'half' } = {
				method: 'PUT',
				headers: {
					'content-type': 'application/octet-stream',
					...this.authHeaders()
				},
				body: webStream as unknown as RequestInit['body'],
				duplex: 'half'
			}
			res = await fetch(`${this.baseUrl}${path}`, init)
		} catch (err) {
			throw Errors.badGateway(`Worker agent unreachable: ${(err as Error).message}`)
		}
		if (!res.ok) {
			throw await mapFileErrorResponse(res)
		}
		return (await res.json()) as UploadedWorkspaceAttachment
	}

	/** 删除指定 Workspace 下的草稿附件目录。 */
	async deleteWorkspaceUpload(params: {
		userId: string,
		workspaceId: string,
		attachmentId: string
	}): Promise<{ deleted: boolean }> {
		const qs = new URLSearchParams({ user_id: params.userId })
		const path = `/workspaces/${encodeURIComponent(params.workspaceId)}/uploads/${encodeURIComponent(params.attachmentId)}?${qs.toString()}`
		const res = await this.rawFetch('DELETE', path, this.authHeaders())
		if (!res.ok) {
			throw await mapFileErrorResponse(res)
		}
		return (await res.json()) as { deleted: boolean }
	}

	private authHeaders(): Record<string, string> {
		const h: Record<string, string> = {}
		if (this.joinToken) {
			h['authorization'] = `Bearer ${this.joinToken}`
		}
		return h
	}

	private headers(): Record<string, string> {
		return {
			'content-type': 'application/json',
			...this.authHeaders()
		}
	}

	private async rawFetch(
		method: string,
		path: string,
		headers: Record<string, string>,
		body?: unknown
	): Promise<Response> {
		try {
			return await fetch(`${this.baseUrl}${path}`, {
				method,
				headers,
				body: body === undefined ? undefined : JSON.stringify(body)
			})
		} catch (err) {
			throw Errors.badGateway(`Worker agent unreachable: ${(err as Error).message}`)
		}
	}

	private async fileRequest<T>(path: string): Promise<T> {
		const res = await this.rawFetch('GET', path, this.authHeaders())
		if (!res.ok) {
			throw await mapFileErrorResponse(res)
		}
		return (await res.json()) as T
	}

	private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
		const res = await this.rawFetch(method, path, this.headers(), body)

		if (!res.ok) {
			const text = await res.text().catch(() => '')
			// 单独把 HTTP 404 映射为 Errors.notFound，便于 syncLiveModel 等调用方按“进程未运行”分支处理
			if (res.status === 404) {
				throw Errors.notFound('Worker session not running')
			}

			throw Errors.badGateway(`Worker agent error (${res.status}): ${text}`)
		}

		return (await res.json()) as T
	}

}
