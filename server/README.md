# server（后端）

Fastify 5 控制面：登录与权限、workspace/session、文件浏览、MCP 与 skills 管理、审计与配额；另含 pi worker 入口。

- 入口：`server/src/index.ts`，生产构建为 `server/dist/index.js`。
- 类型检查：`tsc --noEmit`（即 `npm run check`）。
- 迁移、运维脚本放在 `server/scripts/`。
