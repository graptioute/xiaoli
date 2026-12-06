import {Type} from '@fastify/type-provider-typebox'
import type {FastifyReply} from 'fastify'
import type {ServerConfig} from '../../config.ts'
import type {TokenPair} from '../../domain/auth.service.ts'
import type {AppInstance, RouteContext} from '../context.ts'
import {getAuth, requireAuth} from '../hooks/guards.ts'


const PublicUserSchema = Type.Object({
  id: Type.String(),
  username: Type.String(),
  displayName: Type.String(),
  role: Type.Union([Type.Literal('admin'), Type.Literal('member')]),
  mustChangePassword: Type.Boolean()
})


const LoginBody = Type.Object({
  username: Type.String({ minLength: 1, maxLength: 64 }),
  password: Type.String({ minLength: 1, maxLength: 256 })
})

const ChangePasswordBody = Type.Object({
  currentPassword: Type.String({ minLength: 1, maxLength: 256 }),
  newPassword: Type.String({ minLength: 12, maxLength: 256 })
})

function setAuthCookies(reply: FastifyReply, auth: ServerConfig['auth'], tokens: TokenPair) {

  reply.setCookie(auth.accessCookieName, tokens.accessToken, {
    httpOnly: true,
    secure: auth.cookieSecure,
    sameSite: 'lax',
    path: '/',
    maxAge: auth.accessTtlSec
  })

  reply.setCookie(auth.refreshCookieName, tokens.refreshToken, {
    httpOnly: true,
    secure: auth.cookieSecure,
    sameSite: 'lax',
    path: '/api/auth',
    maxAge: auth.refreshTtlSec
  })

}

function clearAuthCookies(reply: FastifyReply, auth: ServerConfig['auth']) {
  reply.clearCookie(auth.accessCookieName, { path: '/'})
  reply.clearCookie(auth.refreshCookieName, { path: '/api/auth' })
}

export async function registerAuthRoutes(app: AppInstance, { config, authService }: RouteContext) {
  if (!authService) {
    return
  }

  app.post('/api/auth/login', {
    schema: { body: LoginBody, response: { 200: Type.Object({ user: PublicUserSchema })} }
  }, async (request, reply) => {
    const { user, tokens } = await authService.login({
      username: request.body.username,
      password: request.body.password,
      ip: request.ip,
      userAgent: request.headers['user-agent'] ?? null,
    })

    setAuthCookies(reply, config.auth, tokens)
    return { user }
  })

  app.post('/api/auth/refresh', {
    schema: { response: { 200: Type.Object({ user: PublicUserSchema })} }
  }, async (request, reply) => {
    const rawRefreshToken = request.cookies[config.auth.refreshCookieName]
    const { user, tokens } = await authService.refresh({
      rawRefreshToken,
      ip: request.ip,
      userAgent: request.headers['user-agent'] ?? null,
    })

    setAuthCookies(reply, config.auth, tokens)
    return { user }
  })

  app.post('/api/auth/logout', async (request, reply) => {
    await authService.logout({
      rawRefreshToken: request.cookies[config.auth.refreshCookieName],
      auth: request.auth
    })

    clearAuthCookies(reply, config.auth)
    return { ok: true }
  })

  app.get(
    "/api/me",
    { preHandler: [requireAuth], schema: { response: { 200: Type.Object({ user: PublicUserSchema }) } } },
    async (request) => {
      const user = await authService.getMe(getAuth(request).userId);
      return { user };
    },
  );

  app.post(
    "/api/me/password",
    {
      preHandler: [requireAuth],
      schema: { body: ChangePasswordBody, response: { 200: Type.Object({ user: PublicUserSchema }) } },
    },
    async (request, reply) => {
      const { user, tokens } = await authService.changePassword({
        userId: getAuth(request).userId,
        currentPassword: request.body.currentPassword,
        newPassword: request.body.newPassword,
        ip: request.ip,
        userAgent: request.headers["user-agent"] ?? null,
      });
      setAuthCookies(reply, config.auth, tokens);
      return { user };
    },
  )


}
