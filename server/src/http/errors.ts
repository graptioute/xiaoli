import type {FastifyError} from "fastify";
import type {AppInstance} from "./context.ts";
import {AppError} from "../lib/errors.ts";

export function registerErrorHandlers(app: AppInstance) {
  app.setErrorHandler(async (error: FastifyError | AppError, request, reply) => {
    if (error instanceof AppError) {
      const body: { error: { code: string; message: string, details?: unknown } } = {
        error: {code: error.code, message: error.message}
      }

      if (error.details !== undefined) {
        body.error.details = error.details;
      }

      await reply.code(error.statusCode).send(body)
      return
    }

    // TypeBox / Ajv 参数校验失败
    if (error.validation) {
      await reply.code(400).send({
        error: {
          code: 'Validation_error',
          message: error.message,
          details: error.validation
        }
      })
      return
    }

    // Fastify 自身 4xx 错误（如 JSON 语法错误，请求体过大）
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      await reply.code(error.statusCode).send({
        error: {code: 'bad_request', message: error.message}
      })

      return
    }

    request.log.error({err: error}, "unhandled error")
    await reply.code(500).send({
      error: {code: 'internal_error', message: 'Internal server error'}
    })
  })


  app.setNotFoundHandler(async (_request, reply) => {
    await reply.code(404).send({
      error: {code: 'not_found', message: 'Route not found'}
    })
  })
}
