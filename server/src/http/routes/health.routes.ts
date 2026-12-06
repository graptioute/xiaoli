import {Type} from "@fastify/type-provider-typebox";
import type {AppInstance, RouteContext} from "../context.ts";
import {pingDb} from "../../store/db.ts";

const HealthResponse = Type.Object({
  ok: Type.Boolean(),
  env: Type.String(),
  db: Type.Union([Type.Literal("ok"), Type.Literal("skipped")]),
  time: Type.String()
})

export async function registerHealthRoutes(app: AppInstance, {config, db}: RouteContext) {
  app.get('/healthz', {
      schema: {
        response: {
          200: HealthResponse
        }
      }
    },
    async () => {
      if (db) {
        await pingDb(db)
      }
      return {
        ok: true,
        env: config.env,
        db: db ? ("ok" as const) : ("skipped" as const),
        time: new Date().toISOString()
      }
    })
}
