// 路由层的请求体与依赖类型：各路由文件共用，避免循环引用
import type { FastifyBaseLogger } from "fastify";
import type { AgentConfig } from "../config.ts";
import type { SessionManager } from "../manager.ts";

/** 路由层能拿到的运行期依赖，由 createAgentService 组装后注入 */
export type RouteContext = {
  config: AgentConfig;
  manager: SessionManager;
  log: FastifyBaseLogger;
};

/** POST /sessions/:id/:action 里单条动作对应的下行业务指令（req_id 由路由补） */
export type SessionAction = "messages" | "abort" | "compact";

/** 一次性校验 "取自 URL 的 id"，缺失时统一按 404 处理 */
export type SessionParams = { id: string };

/** PATCH /sessions/:id/model 的请求体 */
export type SetModelBody = { req_id: string; model: string; thinking?: string };

/** GET /files 的查询串；hidden=1 时连同点文件一起返回 */
export type ListFilesQuery = { user_id: string; path?: string; hidden?: string };

/** GET /files/content 与 GET /files/download 的查询串 */
export type FilePathQuery = { user_id: string; path: string };
