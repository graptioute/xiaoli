// 会话指令类路由：确保会话、关闭会话、转发 prompt/abort/compact、切模型
// 对应 docs/design.md §8.3.1；所有指令 req_id 由控制面生成并原样回写
import type { FastifyInstance } from "fastify";
import type { StartRequest } from "../manager.ts";
import type { DownFrame } from "../protocol/frames.ts";
import type { EnsureSessionBody, PromptBody } from "../protocol/protocol.ts";
import type { RouteContext, SessionAction, SessionParams, SetModelBody } from "./types.ts";

/** 需要在会话进程上执行的一类动作；action 与 URL 段一一对应 */
const SESSION_ACTIONS = ["messages", "abort", "compact"] as const satisfies readonly SessionAction[];

/** 按动作构造下行业务指令；req_id 保留控制面给的值，便于对账 */
function frameFor(action: SessionAction, body: PromptBody): DownFrame {
  switch (action) {
    case "messages":
      return {
        type: "prompt",
        req_id: body.req_id,
        text: body.text,
        behavior: body.behavior,
        client_message_id: body.client_message_id,
      };
    case "abort":
      return {type: "abort", req_id: body.req_id};
    case "compact":
      return {type: "compact", req_id: body.req_id};
  }
}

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
    const {pid, reused} = await manager.ensure(start);
    await reply.code(reused ? 200 : 201).send({req_id: body.req_id, ok: true, pid, reused});
  });

  app.delete("/sessions/:id", async (request, reply) => {
    const {id} = request.params as SessionParams;
    const closed = await manager.shutdown(id);
    await reply.code(closed ? 200 : 404).send({ok: closed});
  });

  for (const action of SESSION_ACTIONS) {
    app.post(`/sessions/:id/${action}`, async (request, reply) => {
      const {id} = request.params as SessionParams;
      const session = manager.get(id);
      if (!session) {
        await reply.code(404).send({error: "session not running"});
        return;
      }
      const body = (request.body ?? {}) as PromptBody;
      await session.send(frameFor(action, body));
      await reply.code(202).send({req_id: body.req_id, ok: true});
    });
  }

  app.patch("/sessions/:id/model", async (request, reply) => {
    const {id} = request.params as SessionParams;
    const session = manager.get(id);
    if (!session) {
      await reply.code(404).send({error: "session not running"});
      return;
    }
    const body = request.body as SetModelBody;
    await session.send({type: "set_model", req_id: body.req_id, model: body.model, thinking: body.thinking});
    await reply.code(202).send({req_id: body.req_id, ok: true});
  });
}
