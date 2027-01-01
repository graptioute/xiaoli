import { ApiError, apiRequest, refreshSession, triggerUnauthorized } from './http.ts'
import type { ApiResponse, MessageAttachment } from './types.ts'

export type UploadWorkspaceFileOptions = {
	onProgress?: (percent: number) => void
	signal?: AbortSignal
	skipAuthRefresh?: boolean
}

type UploadResponseBody = Partial<ApiResponse<MessageAttachment>> & {
	errors?: ApiError['errors']
}

function parseUploadResponse(xhr: XMLHttpRequest): MessageAttachment {
	const text = xhr.responseText || ''
	let body: UploadResponseBody | null = null

	if (text) {
		try {
			body = JSON.parse(text) as UploadResponseBody
		} catch {
			body = null
		}
	}

	if (xhr.status >= 200 && xhr.status < 300) {
		if (!body || typeof body.code !== 'string') {
			throw new ApiError(xhr.status, 'INVALID_RESPONSE', '服务响应格式异常')
		}
		if (body.code !== 'OK' || !body.data) {
			throw new ApiError(xhr.status, body.code, body.message || '上传失败')
		}
		return body.data
	}

	if (body && typeof body.code === 'string') {
		throw new ApiError(xhr.status, body.code, body.message || xhr.statusText || '上传失败', body.errors)
	}
	throw new ApiError(xhr.status, `HTTP_${xhr.status}`, xhr.statusText || '上传失败')
}

function performUploadXhr(
	url: string,
	file: File,
	options: UploadWorkspaceFileOptions
): Promise<MessageAttachment> {
	return new Promise<MessageAttachment>((resolve, reject) => {
		const xhr = new XMLHttpRequest()
		const formData = new FormData()
		formData.append('file', file)

		const onAbort = () => {
			xhr.abort()
		}

		const cleanup = () => {
			options.signal?.removeEventListener('abort', onAbort)
		}

		if (options.signal?.aborted) {
			reject(new DOMException('Upload aborted', 'AbortError'))
			return
		}
		options.signal?.addEventListener('abort', onAbort, { once: true })

		xhr.open('POST', url)
		xhr.withCredentials = true
		xhr.setRequestHeader('Accept', 'application/json')

		xhr.upload.addEventListener('progress', (event) => {
			if (event.lengthComputable && event.total > 0) {
				const percent = Math.min(100, Math.round((event.loaded / event.total) * 100))
				options.onProgress?.(percent)
			}
		})

		xhr.addEventListener('load', () => {
			cleanup()
			try {
				resolve(parseUploadResponse(xhr))
			} catch (err) {
				reject(err)
			}
		})

		xhr.addEventListener('error', () => {
			cleanup()
			reject(new ApiError(0, 'NETWORK_ERROR', '网络异常，上传失败'))
		})

		xhr.addEventListener('abort', () => {
			cleanup()
			reject(new DOMException('Upload aborted', 'AbortError'))
		})

		xhr.send(formData)
	})
}

export async function uploadWorkspaceFile(
	workspaceId: string,
	file: File,
	options: UploadWorkspaceFileOptions = {}
): Promise<MessageAttachment> {
	const url = `/api/workspaces/${encodeURIComponent(workspaceId)}/uploads`
	try {
		return await performUploadXhr(url, file, options)
	} catch (err) {
		if (
			err instanceof ApiError &&
			err.status === 401 &&
			!options.skipAuthRefresh &&
			!options.signal?.aborted
		) {
			const refreshed = await refreshSession()
			if (refreshed) {
				return uploadWorkspaceFile(workspaceId, file, { ...options, skipAuthRefresh: true })
			}
			triggerUnauthorized()
		}
		throw err
	}
}

export async function deleteWorkspaceUpload(
	workspaceId: string,
	attachmentId: string
): Promise<void> {
	await apiRequest<null>(
		`/api/workspaces/${encodeURIComponent(workspaceId)}/uploads/${encodeURIComponent(attachmentId)}`,
		{ method: 'DELETE' }
	)
}
