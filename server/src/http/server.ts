import type {AppInstance, RouteContext} from "./context.ts";
import type {ServerConfig} from "../config.ts";
import type {AppDb} from "../store/db.ts";
import {AuthService} from "../domain/auth.service.ts";
import cookie from "@fastify/cookie";
import Fastify from "fastify";
import type {TypeBoxTypeProvider} from "@fastify/type-provider-typebox"
import {registerErrorHandlers} from "./errors.ts";
import {registerAuthHook} from "./hooks/auth.ts";
import {registerOriginCheck} from "./hooks/origin.ts";
import {registerAuthRoutes} from "./routes/auth.routes.ts";
import {registerHealthRoutes} from "./routes/health.routes.ts";

export type ControlPlaneService = {
  app: AppInstance,
  close: () => Promise<void>
}

export type ServerDeps = {
  db?: AppDb
}

export async function createServer(config: ServerConfig, deps: ServerDeps = {}): Promise<ControlPlaneService> {
  const app = Fastify({
    logger: {level: config.logLevel},
    bodyLimit: 1024 * 1024
  }).withTypeProvider<TypeBoxTypeProvider>()

  await app.register(cookie)

  const authService = deps.db ? new AuthService(deps.db, config.auth) : undefined
  const context: RouteContext = {config, log: app.log, db: deps.db, authService}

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
