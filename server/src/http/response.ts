import { type TSchema, Type } from '@fastify/type-provider-typebox'

export type SuccessResponse<T> = {
	code: 'OK'
	message: 'success'
	data: T
}

export type ListData<T> = {
	items: T[]
}

export function ok<T>(data: T): SuccessResponse<T> {
	return {
		code: 'OK',
		message: 'success',
		data
	}
}

export function okList<T>(items: T[]): SuccessResponse<ListData<T>> {
	return ok({ items })
}

export function okSchema<T extends TSchema>(data: T) {
	return Type.Object({
		code: Type.Literal('OK'),
		message: Type.Literal('success'),
		data
	})
}

export const okNullSchema = okSchema(Type.Null())
