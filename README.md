# 小荔（Xiaoli）

公司内部多用户 agent 平台。设计方案见 [design.md](design.md)。

## 目录

| 目录      | 角色                | 技术栈                                                           |
|-----------|---------------------|------------------------------------------------------------------|
| `web/`    | **前端**            | Vue 3 + TypeScript + Vite；生产构建到 `web/dist`，由后端静态服务 |
| `server/` | **后端：控制面**    | Fastify 5、MySQL（Kysely + mysql2）、SSE；部署在 K3s             |
| `agent/`  | **后端：worker 侧** | Worker Agent 与会话进程；依赖 pi SDK，部署在 worker 服务器       |

```text
xiaoli/
  web/        前端（单页应用，只通过 HTTP/SSE 与后端通信）
  server/     控制面（Fastify、MySQL、迁移、运维脚本）
  agent/      worker 侧（Worker Agent、会话进程、pi SDK 依赖）
```

控制面和 worker 的依赖是分开的：控制面不装 pi SDK，worker 不装 fastify 和 MySQL 驱动。

## 运行时

Node.js 22.19+（推荐 24 LTS）+ npm。

```bash
node -v              # 22.19 及以上
npm install          # 在 web/ 和 server/ 下分别执行
npm run dev:server   # 后端
npm run dev:web      # 前端（另一个终端）
npm run check        # tsc / vue-tsc 类型检查
```

## 约定

- 前端不 import 后端源码，只走 `/api` 和 SSE。
- 开发时 `web` 的 Vite dev server 代理 `/api` 到 `server`。
- 生产只有一个 Node 进程：`server` 提供 API 并托管 `web/dist`。
- 锁文件用 `package-lock.json`，提交进仓库；CI 用 `npm ci --ignore-scripts`。
