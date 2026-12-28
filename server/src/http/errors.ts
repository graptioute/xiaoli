import type { FastifyError } from 'fastify'
import { AppError, type ErrorCode, type FieldError } from '../lib/errors.ts'
import type { AppInstance } from './context.ts'

type FastifyValidationItem = {
	instancePath?: string
	keyword?: string
	message?: string
	params?: Record<string, unknown>
}

function formatValidationErrors(
	validation: readonly FastifyValidationItem[],
	validationContext?: string
): FieldError[] {
	return validation.map((item) => {
		const basePath = item.instancePath
			? item.instancePath.replace(/^\//, '').replace(/\//g, '.')
			: ''

		let field = basePath
		if (item.keyword === 'required' && typeof item.params?.missingProperty === 'string') {
			field = basePath
				? `${basePath}.${item.params.missingProperty}`
				: item.params.missingProperty
		} else if (
			item.keyword === 'additionalProperties' &&
			typeof item.params?.additionalProperty === 'string'
		) {
			field = basePath
				? `${basePath}.${item.params.additionalProperty}`
				: item.params.additionalProperty
		}

		return {
			field: field || validationContext || 'body',
			message: item.message ?? '参数不合法'
		}
	})
}

function mapFastifyClientErrorCode(statusCode: number): ErrorCode {
	switch (statusCode) {
		case 401:
			return 'UNAUTHORIZED'
		case 403:
			return 'FORBIDDEN'
		case 404:
			return 'NOT_FOUND'
		case 409:
			return 'CONFLICT'
		case 413:
			return 'PAYLOAD_TOO_LARGE'
		case 415:
			return 'UNSUPPORTED_MEDIA_TYPE'
		case 422:
			return 'UNPROCESSABLE_ENTITY'
		case 429:
			return 'TOO_MANY_REQUESTS'
		default:
			return 'BAD_REQUEST'
	}
}

function maskServerErrorMessage(code: ErrorCode): string {
	switch (code) {
		case 'GATEWAY_TIMEOUT':
			return '服务响应超时，请稍后重试'
		case 'BAD_GATEWAY':
			return '后端执行服务暂时不可用，请稍后重试'
		default:
			return 'Internal server error'
	}
}

export function registerErrorHandlers(app: AppInstance) {
	app.setErrorHandler(async (error: FastifyError | AppError, request, reply) => {
		if (error instanceof AppError) {
			if (error.statusCode >= 500) {
				request.log.error({ err: error }, error.message)
				await reply.code(error.statusCode).send({
					code: error.code,
					message: maskServerErrorMessage(error.code)
				})
				return
			}

			const body: { code: ErrorCode; message: string; errors?: FieldError[] } = {
				code: error.code,
				message: error.message
			}
			if (error.errors && error.errors.length > 0) {
				body.errors = error.errors
			}
			await reply.code(error.statusCode).send(body)
			return
		}

		// TypeBox / Ajv 参数校验失败
		if (error.validation) {
			await reply.code(400).send({
				code: 'VALIDATION_ERROR',
				message: '请求参数有误',
				errors: formatValidationErrors(
					error.validation as readonly FastifyValidationItem[],
					error.validationContext
				)
			})
			return
		}

		// Fastify 自身 4xx 错误（如 JSON 语法错误，请求体过大）
		if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
			await reply.code(error.statusCode).send({
				code: mapFastifyClientErrorCode(error.statusCode),
				message: error.message
			})
			return
		}

		request.log.error({ err: error }, 'unhandled error')
		await reply.code(500).send({
			code: 'INTERNAL_ERROR',
			message: 'Internal server error'
		})
	})

	app.setNotFoundHandler(async (_request, reply) => {
		await reply.code(404).send({
			code: 'NOT_FOUND',
			message: 'Route not found'
		})
	})
}
