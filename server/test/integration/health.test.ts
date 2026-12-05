import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.ts";
import { createServer, type ControlPlaneService } from "../../src/http/server.ts";

describe("control plane skeleton", () => {
  let service: ControlPlaneService;

  beforeAll(async () => {
    service = await createServer(loadConfig());
  });

  afterAll(async () => {
    await service.close();
  });

  it("GET /healthz returns 200", async () => {
    const res = await service.app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ok: boolean; env: string; time: string };
    expect(body).toMatchObject({ ok: true, env: "test" });
    expect(Number.isNaN(Date.parse(body.time))).toBe(false);
  });

  it("unknown route returns unified 404 JSON", async () => {
    const res = await service.app.inject({ method: "GET", url: "/api/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      error: { code: "not_found", message: "Route not found" },
    });
  });
});
