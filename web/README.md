# web（前端）

Vue 3 + TypeScript + Vite。

只通过 `/api` 和 SSE 与 `server/` 通信，不 import 后端源码。

- 源码放在 `web/src/`。
- 生产构建输出到 `web/dist/`，由后端 `@fastify/static` 托管。
- 类型检查：`vue-tsc --noEmit -p tsconfig.web.json`（即 `npm run check`）。
