import { isAllowedOrigin } from "../../auth/origin.ts";
import { Errors } from "../../lib/errors.ts";
import type { AppInstance, RouteContext } from "../context.ts";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function registerOriginCheck(app: AppInstance, { config }: RouteContext): void {
  app.addHook("onRequest", async (request) => {
    if (SAFE_METHODS.has(request.method)) {
      return;
    }
    if (!isAllowedOrigin(request.headers.origin, request.headers.host, config.auth.allowedOrigins)) {
      throw Errors.forbidden("Invalid request origin");
    }
  });
}
