// Worker Agent 的 Fastify 服务：REST 管理接口 + 每会话全双工 WS
// 路由按用途分在 routes/ 下：system（健康检查/节点状态/root 操作/只读文件）、sessions（会话启停）、events（WS /sessions/:id）
import Fastify, { type FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import type { AgentConfig } from "../config.ts";
import { SessionManager } from "../session/sessionManager.ts";
import { PathError } from "../paths.ts";
import type { SessionEventFrame } from "../protocol/protocol.ts";
import type { RouteContext } from "../routes/types.ts";
import { registerEventRoutes } from "../routes/events.routes.ts";
import { registerSessionRoutes } from "../routes/sessions.routes.ts";
import { registerSystemRoutes } from "../routes/system.routes.ts";

/** 空闲回收扫描间隔 */
const REAP_MS = 60_000;

/** Worker Agent 的 HTTP/WS 服务与后台定时任务 */
export type AgentService = {
  app: FastifyInstance;
  manager: SessionManager;
  close: () => Promise<void>;
};

/** 从 Authorization 头里取出 token；缺失或格式不对返回 null */
function bearerToken(header: string | undefined): string | null {
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1] ?? null;
}

/**
 * 构造 Worker Agent 服务。所有来自控制面的身份都在这层校验：
 * bearer token、user_id 白名单、路径白名单。
 */
export async function createAgentService(config: AgentConfig): Promise<AgentService> {
  const app = Fastify({logger: {level: process.env.XIAOLI_LOG_LEVEL ?? "info"}});
  const manager = new SessionManager(config.usersRoot, config.maxSessions);
  const context: RouteContext = {config, manager, log: app.log};

  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });

  // 鉴权 hook：/healthz 之外都要求 bearer token
  app.addHook("onRequest", async (request, reply) => {
    if (request.url.startsWith("/healthz")) {
      return;
    }
    if (!config.joinToken) {
      return;
    }
    if (bearerToken(request.headers.authorization) !== config.joinToken) {
      await reply.code(401).send({error: "unauthorized"});
    }
  });

  app.setErrorHandler(async (error: Error, _request, reply) => {
    if (error instanceof PathError) {
      await reply.code(400).send({error: error.message});
      return;
    }
    await reply.code(500).send({error: error.message});
  });

  // ---- 分组路由：鉴权 hook 与错误处理先于注册，对它们同样生效 ----
  await registerSystemRoutes(app, context);
  await registerSessionRoutes(app, context);
  // 事件流要主动推送，注册后拿回广播句柄交给会话事件
  const events = await registerEventRoutes(app, context);

  manager.on("frame", (frame: SessionEventFrame) => events.publish(frame.session_id, frame));
  manager.on(
    "result",
    (res: { sessionId: string; epoch: string; req_id: string; ok: boolean; error?: string }) => {
      events.publish(res.sessionId, {
        type: "result",
        session_id: res.sessionId,
        epoch: res.epoch,
        req_id: res.req_id,
        ok: res.ok,
        ...(res.error !== undefined ? { error: res.error } : {}),
      });
    },
  );
  manager.on(
    "exit",
    (info: { sessionId: string; epoch: string; pid: number; code: number | null; signal: string | null }) => {
      events.onSessionExit(info);
    },
  );
  manager.on("log", (log: { level: string; message: string }) => app.log.info({ agent: log }));

  const reaper = setInterval(() => {
    for (const sessionId of manager.reap()) {
      app.log.info({ sessionId }, "reaped idle session");
    }
  }, REAP_MS);
  reaper.unref();

  return {
    app,
    manager,
    close: async () => {
      clearInterval(reaper);
      await manager.shutdownAll();
      events.close();
      await app.close();
    },
  };
}
