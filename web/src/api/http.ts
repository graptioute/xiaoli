import { extend, type RequestOptionsInit, type ResponseError } from 'umi-request'

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details?: unknown

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

type ErrorBody = {
  error?: {
    code?: string
    message?: string
    details?: unknown
  }
}

let unauthorizedHandler: (() => void) | null = null
let refreshPromise: Promise<boolean> | null = null
let lastRefreshUnauthorized = false

export function setUnauthorizedHandler(handler: () => void): void {
  unauthorizedHandler = handler
}

export function triggerUnauthorized(): void {
  unauthorizedHandler?.()
}

export function wasRefreshUnauthorized(): boolean {
  return lastRefreshUnauthorized
}

export function refreshSession(): Promise<boolean> {
  if (refreshPromise) {
    return refreshPromise
  }

  // 使用原生 fetch，避免与 umi-request 拦截器形成递归死锁
  refreshPromise = fetch('/api/auth/refresh', {
    method: 'POST',
    credentials: 'include',
  })
    .then((res) => {
      lastRefreshUnauthorized = res.status === 401
      return res.ok
    })
    .catch(() => {
      lastRefreshUnauthorized = false
      return false
    })
    .finally(() => {
      refreshPromise = null
    })

  return refreshPromise
}

function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error
  }

  const resErr = error as Partial<ResponseError<ErrorBody>> | undefined
  const status = resErr?.response?.status ?? 0
  const body = resErr?.data

  if (body && typeof body === 'object' && body.error) {
    return new ApiError(
      status,
      body.error.code ?? `http_${status || 'error'}`,
      body.error.message ?? resErr?.response?.statusText ?? '请求失败',
      body.error.details,
    )
  }

  if (status > 0) {
    return new ApiError(
      status,
      `http_${status}`,
      resErr?.response?.statusText || resErr?.message || '请求失败',
    )
  }

  return new ApiError(
    0,
    'network_error',
    error instanceof Error ? error.message : '网络异常，请检查连接',
  )
}

const umiClient = extend({
  credentials: 'include',
  headers: {
    Accept: 'application/json',
  },
  errorHandler: (error: ResponseError) => {
    throw toApiError(error)
  },
})

umiClient.interceptors.request.use((url, options) => {
  return {
    url,
    options: {
      ...options,
      credentials: 'include',
    },
  }
})

const NO_REFRESH_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/refresh',
  '/api/auth/logout',
])

export type ApiRequestOptions = RequestOptionsInit & {
  skipAuthRefresh?: boolean
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { skipAuthRefresh = false, ...rest } = options

  try {
    return await umiClient<T>(path, rest)
  } catch (err) {
    const apiErr = toApiError(err)

    if (apiErr.status === 401 && !skipAuthRefresh && !NO_REFRESH_PATHS.has(path)) {
      const refreshed = await refreshSession()
      if (refreshed) {
        return apiRequest<T>(path, { ...options, skipAuthRefresh: true })
      }
      unauthorizedHandler?.()
    }

    throw apiErr
  }
}
