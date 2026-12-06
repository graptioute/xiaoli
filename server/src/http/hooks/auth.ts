import type {AppInstance, RouteContext} from '../context.ts'
import type {AuthUser} from '../../domain/auth.service.ts'

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthUser | null
  }
}

export function registerAuthHook(app: AppInstance, context: RouteContext) {
  app.decorateRequest('auth', null)

  app.addHook('onRequest',  async (request) => {
    const authService = context.authService
    if (!authService) {
      return
    }

    const token = request.cookies[context.config.auth.accessCookieName]

    if (!token) {
      return;
    }

    request.auth = await authService.authenticateAccessToken(token)

  })

}
