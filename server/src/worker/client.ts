import {AppError, Errors} from '../lib/errors.ts'
import type {EnsureSessionBody, EnsureSessionResponse, PromptBody} from '../protocol/protocol.ts'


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

  sendPrompt(sessionId: string, body: PromptBody): Promise<{req_id: string, ok: true }> {
    return this.request('POST', `/sessions/${encodeURIComponent(sessionId)}/messages`, body)
  }


  abortSession(sessionId: string, reqId: string): Promise<{req_id: string, ok: true }> {
    return this.request('POST', `/sessions/${encodeURIComponent(sessionId)}/abort`, {
      req_id: reqId
    })
  }

  shutdownSession(sessionId: string): Promise<{ ok: boolean }> {
    return this.request('DELETE', `/sessions/${encodeURIComponent(sessionId)}`)
  }

}
