// 系统类路由：健康检查、root 操作（provision）、只读文件
// 对应 docs/design.md §5.3 与 §13.4、§16 路径穿越控制
import type { FastifyInstance } from "fastify";
import { listDir, openDownload, readTextFile } from "../files.ts";
import { runProvision } from "../provision.ts";
import type { FilePathQuery, ListFilesQuery, RouteContext } from "./types.ts";

export async function registerSystemRoutes(app: FastifyInstance, { config, manager }: RouteContext): Promise<void> {
  // ---- 健康检查 ----

  app.get("/healthz", async () => ({ok: true, sessions: manager.summaries().length}));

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
