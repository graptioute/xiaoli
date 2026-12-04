// Worker Agent 的 Fastify 服务：REST 指令 + WS 事件流
// 对应 docs/design.md §8.3.1（传输层已从 Agent 出站 WSS 改为控制面主动连入）
// 路由按用途分在 routes/ 下：system（健康检查/root 操作/只读文件）、sessions（会话指令）、events（事件流）
import Fastify, { type FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import { statfs } from "node:fs/promises";
import type { AgentConfig } from "../config.ts";
import { SessionManager } from "../manager.ts";
import { PathError } from "../paths.ts";
import type { Upstream } from "../protocol/protocol.ts";
import type { RouteContext } from "../routes/types.ts";
import { registerEventRoutes } from "../routes/events.ts";
import { registerSessionRoutes } from "../routes/sessions.ts";
import { registerSystemRoutes } from "../routes/system.ts";

/** 心跳间隔，与 §8.3.3 的 30 秒失联判定对应 */
const HEARTBEAT_MS = 10_000;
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

  await app.register(websocket);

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
  // 事件流要主动推送，注册后拿回广播句柄交给后台任务与会话事件
  const events = await registerEventRoutes(app, context);

  manager.on("frame", (frame: Upstream) => events.broadcast(frame));
  manager.on("exit", (info: { sessionId: string; pid: number; code: number | null; signal: string | null }) => {
    events.broadcast({
      type: "worker_exited",
      session_id: info.sessionId,
      pid: info.pid,
      exit_code: info.code,
      signal: info.signal,
    });
  });
  manager.on("log", (log: { level: string; message: string }) => app.log.info({agent: log}));

  const heartbeat = setInterval(() => {
    void diskFreeBytes(config.usersRoot).then((free) => {
      events.broadcast({
        type: "heartbeat",
        at: new Date().toISOString(),
        sessions: manager.summaries().length,
        load: manager.load(free)
      });
    });
  }, HEARTBEAT_MS);

  const reaper = setInterval(() => {
    for (const sessionId of manager.reap()) {
      app.log.info({sessionId}, "reaped idle session");
    }
  }, REAP_MS);

  return {
    app,
    manager,
    close: async () => {
      clearInterval(heartbeat);
      clearInterval(reaper);
      await manager.shutdownAll();
      events.close();
      await app.close();
    },
  };
}

/** 用户根目录所在分区的可用字节，写进心跳用于磁盘告警 */
async function diskFreeBytes(path: string): Promise<number> {
  try {
    const info = await statfs(path);
    return Number(info.bavail) * Number(info.bsize);
  } catch {
    return 0;
  }
}
