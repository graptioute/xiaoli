import {Type} from "@fastify/type-provider-typebox";
import type {  AppInstance, RouteContext} from "../context.ts";

const HealthResponse = Type.Object({
  ok: Type.Boolean(),
  env: Type.String(),
  time: Type.String()
})

export async function registerHealthRoutes(app: AppInstance, {config}: RouteContext) {
  app.get('/healthz', {
      schema: {
        response: {
          200: HealthResponse
        }
      }
    },
    async () => ({
      ok: true,
      env: config.env,
      time: new Date().toISOString()
    }))
}
