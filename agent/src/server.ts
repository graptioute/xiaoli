// Worker Agent 的 Fastify 服务：REST 指令 + WS 事件流
// 对应 docs/design.md §8.3.1（传输层已从 Agent 出站 WSS 改为控制面主动连入）
import Fastify, { type FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import { statfs } from "node:fs/promises";
import type { WebSocket } from "ws";
import type { AgentConfig } from "./config.ts";
import { listDir, openDownload, readTextFile } from "./files.ts";
import { SessionManager, type StartRequest } from "./manager.ts";
import { runProvision } from "./provision.ts";
import { PathError } from "./paths.ts";
import type { EnsureSessionBody, PromptBody, Upstream } from "./protocol.ts";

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

/** 订阅事件的 WS 客户端集合，按连接隔离，断开时移除 */
type Subscriber = { socket: WebSocket; sessions: Set<string> | null };

/**
 * 构造 Worker Agent 服务。所有来自控制面的身份都在这层校验：
 * bearer token、user_id 白名单、路径白名单。
 */
export async function createAgentService(config: AgentConfig): Promise<AgentService> {
  const app = Fastify({logger: {level: process.env.XIAOLI_LOG_LEVEL ?? "info"}});
  const manager = new SessionManager(config.usersRoot, config.maxSessions);
  const subscribers = new Set<Subscriber>();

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

  app.get("/healthz", async () => ({ok: true, sessions: manager.summaries().length}));

  // ---- 会话指令 ----

  app.post("/sessions", async (request, reply) => {
    const body = request.body as EnsureSessionBody;
    const start: StartRequest = {
      sessionId: body.session_id,
      userId: body.user_id,
      workspaceId: body.workspace_id,
      sessionFile: null,
      initConfig: {},
    };
    const {pid, reused} = await manager.ensure(start);
    await reply.code(reused ? 200 : 201).send({req_id: body.req_id, ok: true, pid, reused});
  });

  app.delete("/sessions/:id", async (request, reply) => {
    const {id} = request.params as { id: string };
    const closed = await manager.shutdown(id);
    await reply.code(closed ? 200 : 404).send({ok: closed});
  });

  for (const action of ["messages", "abort", "compact"] as const) {
    app.post(`/sessions/:id/${action}`, async (request, reply) => {
      const {id} = request.params as { id: string };
      const session = manager.get(id);
      if (!session) {
        await reply.code(404).send({error: "session not running"});
        return;
      }
      const body = (request.body ?? {}) as PromptBody;
      if (action === "messages") {
        await session.send({
          type: "prompt",
          req_id: body.req_id,
          text: body.text,
          behavior: body.behavior,
          client_message_id: body.client_message_id,
        });
      } else if (action === "abort") {
        await session.send({type: "abort", req_id: body.req_id});
      } else {
        await session.send({type: "compact", req_id: body.req_id});
      }
      await reply.code(202).send({req_id: body.req_id, ok: true});
    });
  }

  app.patch("/sessions/:id/model", async (request, reply) => {
    const {id} = request.params as { id: string };
    const session = manager.get(id);
    if (!session) {
      await reply.code(404).send({error: "session not running"});
      return;
    }
    const body = request.body as { req_id: string; model: string; thinking?: string };
    await session.send({type: "set_model", req_id: body.req_id, model: body.model, thinking: body.thinking});
    await reply.code(202).send({req_id: body.req_id, ok: true});
  });

  // ---- root 操作 ----

  app.post("/provision", async (request, reply) => {
    const result = await runProvision(request.body as Record<string, unknown>);
    await reply.code(result.code === 0 ? 200 : 500).send(result);
  });

  // ---- 只读文件 ----

  app.get("/files", async (request) => {
    const query = request.query as { user_id: string; path?: string; hidden?: string };
    return listDir(config.usersRoot, query.user_id, query.path ?? "", query.hidden === "1");
  });

  app.get("/files/content", async (request) => {
    const query = request.query as { user_id: string; path: string };
    return readTextFile(config.usersRoot, query.user_id, query.path);
  });

  app.get("/files/download", async (request, reply) => {
    const query = request.query as { user_id: string; path: string };
    const {handle, size} = await openDownload(config.usersRoot, query.user_id, query.path);
    reply.header("content-length", size);
    await reply.send(handle.createReadStream());
  });

  // ---- 事件流 ----

  app.get("/agent/events", {websocket: true}, (socket: WebSocket) => {
    const subscriber: Subscriber = {socket, sessions: null};
    subscribers.add(subscriber);

    socket.on("message", (raw: Buffer) => {
      try {
        const message = JSON.parse(raw.toString("utf8")) as {
          type: string;
          session_id?: string;
          from_seq?: number;
        };
        if (message.type === "subscribe" && message.session_id) {
          const session = manager.get(message.session_id);
          if (!session) {
            socket.send(JSON.stringify({type: "error", error: "session not running"}));
            return;
          }
          const from = message.from_seq ?? session.ring.next;
          if (session.ring.has(from)) {
            for (const frame of session.replay(from)) {
              socket.send(JSON.stringify(frame));
            }
          } else {
            socket.send(JSON.stringify({
              type: "snapshot",
              at: new Date().toISOString(),
              sessions: manager.summaries()
            }));
          }
        }
      } catch (error) {
        socket.send(JSON.stringify({type: "error", error: (error as Error).message}));
      }
    });

    const dispose = () => subscribers.delete(subscriber);
    socket.on("close", dispose);
    socket.on("error", dispose);

    // 新连接立即推一份 snapshot，控制面据此对齐状态
    void broadcast({type: "snapshot", at: new Date().toISOString(), sessions: manager.summaries()});
  });

  /** 向所有订阅连接广播一帧；已关闭的连接顺手移除 */
  function broadcast(frame: Upstream): void {
    const payload = JSON.stringify(frame);
    for (const subscriber of subscribers) {
      if (subscriber.socket.readyState === subscriber.socket.OPEN) {
        subscriber.socket.send(payload);
      } else {
        subscribers.delete(subscriber);
      }
    }
  }

  manager.on("frame", (frame: Upstream) => broadcast(frame));
  manager.on("exit", (info: { sessionId: string; pid: number; code: number | null; signal: string | null }) => {
    broadcast({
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
      broadcast({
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
      for (const subscriber of subscribers) {
        subscriber.socket.close();
      }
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
