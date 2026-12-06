import type {FastifyRequest} from 'fastify'
import {Errors} from '../../lib/errors.ts'

export async function requireAuth(request: FastifyRequest) {
  if (!request.auth) {
    throw Errors.unauthorized( )
  }
}

export async function requireAdmin(request: FastifyRequest) {
  if (!request.auth) {
    throw Errors.unauthorized( )
  }

  if (request.auth.role !== 'admin') {
    throw Errors.forbidden('Admin privilege required')
  }
}

export function getAuth(request: FastifyRequest) {
  if (!request.auth) {
    throw Errors.unauthorized( )
  }

  return request.auth
}
