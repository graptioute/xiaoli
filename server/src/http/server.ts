import type {AppInstance, RouteContext} from "./context.ts";
import type {ServerConfig} from "../config.ts";
import type {AppDb} from "../store/db.ts";
import {AuthService} from "../domain/auth.service.ts";
import {RedisLoginGuard} from "../auth/guard/RedisLoginGuard.ts";
import {RedisAuthTokenStore} from "../store/repositories/auth-token.redis.ts";
import cookie from "@fastify/cookie";
import Fastify from "fastify";
import type {TypeBoxTypeProvider} from "@fastify/type-provider-typebox"
import {registerErrorHandlers} from "./errors.ts";
import {registerAuthHook} from "./hooks/auth.ts";
import {registerOriginCheck} from "./hooks/origin.ts";
import {registerAuthRoutes} from "./routes/auth.routes.ts";
import {registerHealthRoutes} from "./routes/health.routes.ts";
import type {AppRedis} from '../store/redis.ts'

export type ControlPlaneService = {
  app: AppInstance,
  close: () => Promise<void>
}

export type ServerDeps = {
  db?: AppDb,
  redis?: AppRedis
}

export async function createServer(config: ServerConfig, deps: ServerDeps = {}): Promise<ControlPlaneService> {
  const app = Fastify({
    logger: {level: config.logLevel},
    bodyLimit: 1024 * 1024
  }).withTypeProvider<TypeBoxTypeProvider>()

  await app.register(cookie)

  let authService: AuthService | undefined
  if (deps.db && deps.redis) {
    const tokenStore = new RedisAuthTokenStore(deps.redis)
    const guard = new RedisLoginGuard(deps.redis)
    authService = new AuthService(deps.db, tokenStore, guard, config.auth)
  }
  const context: RouteContext = {config, log: app.log, db: deps.db, redis: deps.redis, authService}

  registerOriginCheck(app, context)
  registerAuthHook(app, context)
  registerErrorHandlers(app)

  await registerHealthRoutes(app, context)
  await registerAuthRoutes(app, context)

  return {
    app,
    close: async () => {
      await app.close()
    }
  }
}
