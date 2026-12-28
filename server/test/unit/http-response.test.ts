import { Type, type TypeBoxTypeProvider } from '@fastify/type-provider-typebox'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { registerErrorHandlers } from '../../src/http/errors.ts'
import { ok, okList } from '../../src/http/response.ts'
import { Errors } from '../../src/lib/errors.ts'

function createTestApp() {
	const app = Fastify({ logger: false, bodyLimit: 64 }).withTypeProvider<TypeBoxTypeProvider>()
	registerErrorHandlers(app)
	return app
}

describe('unified HTTP response format', () => {
	it('wraps single objects, null, and lists with ok/okList without traceId', () => {
		expect(ok({ id: '1' })).toEqual({
			code: 'OK',
			message: 'success',
			data: { id: '1' }
		})
		expect(ok(null)).toEqual({
			code: 'OK',
			message: 'success',
			data: null
		})
		expect(okList([{ id: '1' }])).toEqual({
			code: 'OK',
			message: 'success',
			data: { items: [{ id: '1' }] }
		})
	})

	it('formats AppError 4xx responses with and without field errors', async () => {
		const app = createTestApp()
		app.get('/err-simple', async () => {
			throw Errors.conflict('会话已归档')
		})
		app.get('/err-fields', async () => {
			throw Errors.badRequest('参数校验失败', [
				{ field: 'phone', message: '手机号格式不正确' }
			])
		})

		const r1 = await app.inject({ method: 'GET', url: '/err-simple' })
		expect(r1.statusCode).toBe(409)
		expect(r1.json()).toEqual({
			code: 'CONFLICT',
			message: '会话已归档'
		})
		expect(r1.json()).not.toHaveProperty('traceId')

		const r2 = await app.inject({ method: 'GET', url: '/err-fields' })
		expect(r2.statusCode).toBe(400)
		expect(r2.json()).toEqual({
			code: 'BAD_REQUEST',
			message: '参数校验失败',
			errors: [{ field: 'phone', message: '手机号格式不正确' }]
		})
		expect(r2.json()).not.toHaveProperty('traceId')

		await app.close()
	})

	it('masks 502 and 504 AppError messages so internal details do not leak', async () => {
		const app = createTestApp()
		app.get('/err-502', async () => {
			throw Errors.badGateway('Worker agent unreachable: http://10.0.0.1:8080 secret')
		})
		app.get('/err-504', async () => {
			throw Errors.gatewayTimeout('Worker command timed out: prompt')
		})

		const r502 = await app.inject({ method: 'GET', url: '/err-502' })
		expect(r502.statusCode).toBe(502)
		expect(r502.json()).toEqual({
			code: 'BAD_GATEWAY',
			message: '后端执行服务暂时不可用，请稍后重试'
		})
		expect(r502.payload).not.toContain('10.0.0.1')
		expect(r502.json()).not.toHaveProperty('traceId')

		const r504 = await app.inject({ method: 'GET', url: '/err-504' })
		expect(r504.statusCode).toBe(504)
		expect(r504.json()).toEqual({
			code: 'GATEWAY_TIMEOUT',
			message: '服务响应超时，请稍后重试'
		})
		expect(r504.json()).not.toHaveProperty('traceId')

		await app.close()
	})

	it('normalizes Ajv validation errors for missing fields, query bounds, and empty body', async () => {
		const app = createTestApp()
		app.post(
			'/validate-body',
			{
				schema: {
					body: Type.Object({
						phone: Type.String({ minLength: 11 }),
						quantity: Type.Integer({ minimum: 1 })
					})
				}
			},
			async () => ok(null)
		)
		app.get(
			'/validate-query',
			{
				schema: {
					querystring: Type.Object({
						limit: Type.Integer({ minimum: 1 })
					})
				}
			},
			async () => ok(null)
		)
		app.patch(
			'/validate-empty',
			{
				schema: {
					body: Type.Object(
						{
							title: Type.Optional(Type.String())
						},
						{ minProperties: 1 }
					)
				}
			},
			async () => ok(null)
		)

		const missingRes = await app.inject({
			method: 'POST',
			url: '/validate-body',
			payload: { quantity: 1 }
		})
		expect(missingRes.statusCode).toBe(400)
		expect(missingRes.json()).toMatchObject({
			code: 'VALIDATION_ERROR',
			message: '请求参数有误',
			errors: [expect.objectContaining({ field: 'phone', message: expect.any(String) })]
		})
		expect(missingRes.json()).not.toHaveProperty('traceId')

		const queryRes = await app.inject({
			method: 'GET',
			url: '/validate-query?limit=0'
		})
		expect(queryRes.statusCode).toBe(400)
		expect(queryRes.json()).toMatchObject({
			code: 'VALIDATION_ERROR',
			message: '请求参数有误',
			errors: [expect.objectContaining({ field: 'limit', message: expect.any(String) })]
		})

		const emptyRes = await app.inject({
			method: 'PATCH',
			url: '/validate-empty',
			payload: {}
		})
		expect(emptyRes.statusCode).toBe(400)
		expect(emptyRes.json()).toMatchObject({
			code: 'VALIDATION_ERROR',
			message: '请求参数有误',
			errors: [expect.objectContaining({ field: 'body', message: expect.any(String) })]
		})

		await app.close()
	})

	it('maps invalid JSON, 413 payload too large, unhandled 500, and 404 consistently', async () => {
		const app = createTestApp()
		app.post('/echo', async (request) => ok(request.body))
		app.get('/boom', async () => {
			throw new Error('database exploded')
		})

		const badJson = await app.inject({
			method: 'POST',
			url: '/echo',
			headers: { 'content-type': 'application/json' },
			payload: '{bad'
		})
		expect(badJson.statusCode).toBe(400)
		expect(badJson.json()).toMatchObject({
			code: 'BAD_REQUEST',
			message: expect.any(String)
		})
		expect(badJson.json()).not.toHaveProperty('traceId')

		const tooLarge = await app.inject({
			method: 'POST',
			url: '/echo',
			headers: { 'content-type': 'application/json' },
			payload: JSON.stringify({ data: 'x'.repeat(128) })
		})
		expect(tooLarge.statusCode).toBe(413)
		expect(tooLarge.json()).toMatchObject({
			code: 'PAYLOAD_TOO_LARGE',
			message: expect.any(String)
		})
		expect(tooLarge.json()).not.toHaveProperty('traceId')

		const boom = await app.inject({ method: 'GET', url: '/boom' })
		expect(boom.statusCode).toBe(500)
		expect(boom.json()).toEqual({
			code: 'INTERNAL_ERROR',
			message: 'Internal server error'
		})
		expect(boom.json()).not.toHaveProperty('traceId')

		const notFound = await app.inject({ method: 'GET', url: '/missing' })
		expect(notFound.statusCode).toBe(404)
		expect(notFound.json()).toEqual({
			code: 'NOT_FOUND',
			message: 'Route not found'
		})
		expect(notFound.json()).not.toHaveProperty('traceId')

		await app.close()
	})
})
