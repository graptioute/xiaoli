export type FieldError = {
	field: string
	message: string
}

export type ErrorCode =
	| 'BAD_REQUEST'
	| 'VALIDATION_ERROR'
	| 'UNAUTHORIZED'
	| 'FORBIDDEN'
	| 'NOT_FOUND'
	| 'CONFLICT'
	| 'UNPROCESSABLE_ENTITY'
	| 'TOO_MANY_REQUESTS'
	| 'PAYLOAD_TOO_LARGE'
	| 'UNSUPPORTED_MEDIA_TYPE'
	| 'INTERNAL_ERROR'
	| 'BAD_GATEWAY'
	| 'GATEWAY_TIMEOUT'

export class AppError extends Error {
	readonly statusCode: number
	readonly code: ErrorCode
	readonly errors?: FieldError[]

	constructor(statusCode: number, code: ErrorCode, message: string, errors?: FieldError[]) {
		super(message)
		this.name = 'AppError'
		this.statusCode = statusCode
		this.code = code
		this.errors = errors
	}
}

export const Errors = {
	badRequest: (message: string, errors?: FieldError[]) =>
		new AppError(400, 'BAD_REQUEST', message, errors),
	unauthorized: (message = 'Authentication required') =>
		new AppError(401, 'UNAUTHORIZED', message),
	forbidden: (message = 'Forbidden') => new AppError(403, 'FORBIDDEN', message),
	notFound: (message = 'Not found') => new AppError(404, 'NOT_FOUND', message),
	conflict: (message: string) => new AppError(409, 'CONFLICT', message),
	unprocessable: (message: string, errors?: FieldError[]) =>
		new AppError(422, 'UNPROCESSABLE_ENTITY', message, errors),
	tooManyRequests: (message = 'Too many requests') =>
		new AppError(429, 'TOO_MANY_REQUESTS', message),
	payloadTooLarge: (message = 'Payload too large') =>
		new AppError(413, 'PAYLOAD_TOO_LARGE', message),
	badGateway: (message = 'Bad gateway') => new AppError(502, 'BAD_GATEWAY', message),
	gatewayTimeout: (message = 'Gateway timeout') =>
		new AppError(504, 'GATEWAY_TIMEOUT', message)
}
