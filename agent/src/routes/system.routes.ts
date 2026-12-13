// 系统类路由：健康检查、节点状态、root 操作（provision）、只读文件
// 对应 docs/design.md §5.3 与 §13.4、§16 路径穿越控制
import { statfs } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { listDir, openDownload, readTextFile } from "../files.ts";
import type { AgentStatusResponse } from "../protocol/protocol.ts";
import { runProvision } from "../provision.ts";
import type { FilePathQuery, ListFilesQuery, RouteContext } from "./types.ts";

/** 用户根目录所在分区的可用字节，用于控制面磁盘监控与告警 */
async function diskFreeBytes(path: string): Promise<number> {
  try {
    const info = await statfs(path);
    return Number(info.bavail) * Number(info.bsize);
  } catch {
    return 0;
  }
}

export async function registerSystemRoutes(app: FastifyInstance, { config, manager }: RouteContext): Promise<void> {
  // ---- 健康检查与节点状态 ----

  app.get("/healthz", async () => ({ok: true, sessions: manager.summaries().length}));

  app.get("/agent/status", async (): Promise<AgentStatusResponse> => {
    const free = await diskFreeBytes(config.usersRoot);
    return {
      at: new Date().toISOString(),
      load: manager.load(free),
      sessions: manager.summaries(),
    };
  });

  // ---- root 操作 ----

  app.post("/provision", async (request, reply) => {
    const result = await runProvision(request.body as Record<string, unknown>);
    await reply.code(result.code === 0 ? 200 : 500).send(result);
  });

  // ---- 只读文件 ----

  app.get("/files", async (request) => {
    const query = request.query as ListFilesQuery;
    return listDir(config.usersRoot, query.user_id, query.path ?? "", query.hidden === "1");
  });

  app.get("/files/content", async (request) => {
    const query = request.query as FilePathQuery;
    return readTextFile(config.usersRoot, query.user_id, query.path);
  });

  app.get("/files/download", async (request, reply) => {
    const query = request.query as FilePathQuery;
    const {handle, size} = await openDownload(config.usersRoot, query.user_id, query.path);
    reply.header("content-length", size);
    await reply.send(handle.createReadStream());
  });
}
