import {AppError, Errors} from '../lib/errors.ts'
import type {
  AgentSessionMessagesResponse,
  AgentStatusResponse,
  EnsureSessionBody,
  EnsureSessionResponse
} from '../protocol/protocol.ts'


export class AgentClient {
  private readonly baseUrl: string
  private readonly joinToken: string | null

  constructor(baseUrl: string, joinToken: string | null) {
    this.baseUrl = baseUrl.replace(/\/+$/, '')
    this.joinToken = joinToken
  }


  private headers() {
    const h: Record<string, string> = { "content-type": 'application/json'}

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
      const text = await res.text().catch(() => "")
      if (res.status === 404) {
        throw Errors.notFound("Worker session not running")
      }

      throw new AppError(502, 'internal_error', `Worker agent error (${res.status}): ${text}`)
    }

    return (await res.json()) as T
  }

  ensureSession(body: EnsureSessionBody): Promise<EnsureSessionResponse> {
    return this.request<EnsureSessionResponse>("POST", '/sessions', body)
  }

  getStatus(): Promise<AgentStatusResponse> {
    return this.request<AgentStatusResponse>('GET', '/agent/status')
  }

  shutdownSession(sessionId: string): Promise<{ ok: boolean }> {
    return this.request('DELETE', `/sessions/${encodeURIComponent(sessionId)}`)
  }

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
      workspace_id: params.workspaceId,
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

}
