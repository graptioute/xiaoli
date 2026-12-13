// 会话生命周期路由：仅保留创建/复用（POST /sessions）与强制关闭（DELETE /sessions/:id）
// 会话运行期间的控制指令（prompt/abort/compact/set_model/shutdown）全部走 WS /sessions/:id
import type { FastifyInstance } from "fastify";
import type { StartRequest } from "../session/sessionManager.ts";
import type { EnsureSessionBody } from "../protocol/protocol.ts";
import type { RouteContext, SessionParams } from "./types.ts";

export async function registerSessionRoutes(app: FastifyInstance, { config, manager }: RouteContext): Promise<void> {
  app.post("/sessions", async (request, reply) => {
    const body = request.body as EnsureSessionBody;
    const provider = body.provider ?? config.defaultModel.provider;
    const model = body.model ?? config.defaultModel.model;
    const api = body.api ?? config.defaultModel.api;
    const baseUrl = body.base_url ?? config.defaultModel.baseUrl;
    const apiKey = body.api_key ?? config.defaultModel.apiKey;
    const initConfig: Record<string, unknown> = {
      provider,
      model,
      ...(api ? { api } : {}),
      ...(baseUrl ? { base_url: baseUrl } : {}),
      ...(apiKey ? { api_key: apiKey } : {}),
      ...(body.thinking_level ? { thinking_level: body.thinking_level } : {}),
    };
    const start: StartRequest = {
      sessionId: body.session_id,
      userId: body.user_id,
      workspaceId: body.workspace_id,
      sessionFile: null,
      initConfig,
    };
    const { pid, epoch, reused } = await manager.ensure(start);
    await reply.code(reused ? 200 : 201).send({ req_id: body.req_id, ok: true, pid, epoch, reused });
  });

  app.delete("/sessions/:id", async (request, reply) => {
    const { id } = request.params as SessionParams;
    const closed = await manager.shutdown(id);
    await reply.code(closed ? 200 : 404).send({ ok: closed });
  });
}
