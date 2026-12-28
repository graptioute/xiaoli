/** Workspace 文件服务错误码，由 HTTP 层映射为精确状态码 */
export type FileErrorCode =
	| 'INVALID_PATH'
	| 'PATH_ESCAPED'
	| 'NOT_FOUND'
	| 'NOT_A_DIRECTORY'
	| 'NOT_A_FILE'
	| 'FILE_TOO_LARGE'

const ERROR_STATUS: Record<FileErrorCode, number> = {
	INVALID_PATH: 400,
	PATH_ESCAPED: 403,
	NOT_FOUND: 404,
	NOT_A_DIRECTORY: 400,
	NOT_A_FILE: 400,
	FILE_TOO_LARGE: 413,
}

/** 携带明确业务码与 HTTP 状态码的文件服务异常 */
export class FileServiceError extends Error {
	readonly code: FileErrorCode
	readonly statusCode: number

	constructor(code: FileErrorCode, message: string) {
		super(message)
		this.name = 'FileServiceError'
		this.code = code
		this.statusCode = ERROR_STATUS[code]
	}
}
