import { extend, type RequestOptionsInit, type ResponseError } from 'umi-request'
import type { ApiFieldError, ApiResponse } from './types.ts'

export class ApiError extends Error {
	readonly status: number
	readonly code: string
	readonly errors?: ApiFieldError[]

	constructor(status: number, code: string, message: string, errors?: ApiFieldError[]) {
		super(message)
		this.name = 'ApiError'
		this.status = status
		this.code = code
		this.errors = errors
	}
}

type ErrorBody = {
	code?: string
	message?: string
	errors?: ApiFieldError[]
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
		credentials: 'include'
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

	if (body && typeof body === 'object' && typeof body.code === 'string') {
		return new ApiError(
			status,
			body.code,
			body.message ?? resErr?.response?.statusText ?? '请求失败',
			body.errors
		)
	}

	if (status > 0) {
		return new ApiError(
			status,
			`HTTP_${status}`,
			resErr?.response?.statusText || resErr?.message || '请求失败'
		)
	}

	return new ApiError(
		0,
		'NETWORK_ERROR',
		error instanceof Error ? error.message : '网络异常，请检查连接'
	)
}

const umiClient = extend({
	credentials: 'include',
	headers: {
		Accept: 'application/json'
	},
	errorHandler: (error: ResponseError) => {
		throw toApiError(error)
	}
})

umiClient.interceptors.request.use((url, options) => {
	return {
		url,
		options: {
			...options,
			credentials: 'include'
		}
	}
})

const NO_REFRESH_PATHS = new Set([
	'/api/auth/login',
	'/api/auth/refresh',
	'/api/auth/logout'
])

export type ApiRequestOptions = RequestOptionsInit & {
	skipAuthRefresh?: boolean
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
	const { skipAuthRefresh = false, ...rest } = options

	try {
		const res = await umiClient<ApiResponse<T>>(path, rest)
		if (!res || typeof res !== 'object' || typeof res.code !== 'string') {
			throw new ApiError(200, 'INVALID_RESPONSE', '服务响应格式异常')
		}
		if (res.code !== 'OK') {
			throw new ApiError(200, res.code, res.message || '请求失败')
		}
		return res.data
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
