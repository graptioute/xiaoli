import type {AppInstance, RouteContext} from "./context.ts";
import type {ServerConfig} from "../config.ts";
import cookie from "@fastify/cookie";
import Fastify from "fastify";
import type {TypeBoxTypeProvider} from "@fastify/type-provider-typebox"
import {registerErrorHandlers} from "./errors.ts";
import {registerHealthRoutes} from "./routes/health.routes.ts";

export type ControlPlaneService = {
  app: AppInstance,
  close: () => Promise<void>
}

export async function createServer(config: ServerConfig): Promise<ControlPlaneService> {
  const app = Fastify({
    logger: {level: config.logLevel},
    bodyLimit: 1024 * 1024
  }).withTypeProvider<TypeBoxTypeProvider>()

  await app.register(cookie)

  registerErrorHandlers(app)

  const context: RouteContext = {config, log: app.log}

  await registerHealthRoutes(app, context)

  return {
    app,
    close: async () => {
      await app.close()
    }
  }
}
