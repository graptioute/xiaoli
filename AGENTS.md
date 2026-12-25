# AGENTS.md

本文件为小荔（Xiaoli）仓库的 AI 编程协作规范。修改代码前先阅读相关约束；涉及事件流与核心架构时，优先查阅 `docs/design.md`、`docs/events-stream.md` 与 `docs/local-dev.md`。

## 1. 仓库结构与依赖边界

| 目录 | 角色 | 技术栈 |
|---|---|---|
| `web/` | 前端单页应用 | Vue 3 + Pinia + TypeScript + Vite + Tailwind CSS |
| `server/` | 控制面后端 | Fastify 5 + Kysely/MySQL + Redis + SSE |
| `agent/` | Worker 侧运行面 | Fastify/WS + 会话进程 + `@earendil-works/pi-coding-agent` |

- **严格跨包隔离**：
  - `web/` 禁止直接 import `server/` 或 `agent/` 源码，只通过 `/api` 与 SSE 通信。
  - `server/` 不安装 pi SDK；`agent/` 不安装 MySQL 驱动或控制面依赖。
- **协议与类型同步**：修改会话/事件协议字段时，同步检查 `agent/src/protocol/protocol.ts`、`server/src/protocol/protocol.ts` 与 `web/src/api/types.ts`。
- **包管理**：运行时为 Node.js `>=22.19` + `npm`，各子包各自维护 `package-lock.json`，不要跨包混装依赖。

## 2. 常用验证命令

改动代码后，至少执行受影响子包的类型检查与测试：

```bash
npm run check                  # 全量类型检查（server + agent + web）
npm run check:web              # vue-tsc --noEmit -p tsconfig.web.json
npm run check:server           # tsc -p tsconfig.json --noEmit
npm run check:agent            # tsc -p tsconfig.json --noEmit

npm --prefix server test       # server 单元测试（Vitest）
npm --prefix agent test        # agent 单元测试（node --test）

npm run build:web              # 前端类型检查 + Vite 构建
npm run build:server           # 控制面编译
npm run build:agent            # worker 侧编译
```

## 3. 代码风格与 TypeScript 约束

- **格式约定**（见 `.editorconfig`）：代码文件统一使用 **Tab 缩进**（宽度 2）、LF 换行、UTF-8、文件末尾保留空行、无尾随空格。
- **严格 TypeScript**：
  - 三端均开启 `strict: true` 与 `allowImportingTsExtensions: true`，内部相对导入保留 `.ts` 后缀。
  - `web/` 与 `server/` 开启了 `verbatimModuleSyntax: true` 与 `erasableSyntaxOnly: true`：仅作类型使用的导入必须写 `import type`，禁止使用 `enum`、`namespace`、构造函数参数属性等非可擦除语法。
  - `server/` 与 `agent/` 开启了 `noUncheckedIndexedAccess: true`，访问数组/字典索引前需做好空值收窄。

## 4. 状态管理与模块设计约束

- **单一事实来源（SSOT）**：在 composable、Pinia store 或 class 内部，若闭包/实例已持有权威状态（如 `sessionId: Ref`、`streams: Map`），私有辅助函数应统一在首行通过局部常量快照读取（如 `const activeId = sessionId.value`），不要把该状态的衍生值作为入参层层透传。
- **禁止伪解耦参数**：为私有 helper 增加状态入参前，必须核查其整条下游调用链；若下游函数仍隐式读取同一闭包/实例状态（例如 `closeEntry` 内部的 `sync*` 读取 `sessionId.value`），说明该参数无法独立变化，应移除参数并统一读取权威状态。
- **同文件范式对齐**：新增私有 helper 前，先对齐同文件已有兄弟 helper 的状态读取方式、命名与清理路径，不在同一模块内混用“传参”与“读闭包”两种风格。
- **复杂状态模块先定边界**：修改或新增多状态/异步模块前，先明确区分：
  1. 唯一状态源有哪些；
  2. 哪些是纯函数（不触碰闭包/外部状态）；
  3. 哪些是状态操作 helper（统一从闭包读取权威状态）。
- **异步回调与竞态守卫**：跨 `await`、`setTimeout` 或事件监听器执行逻辑时，必须重新校验生命周期与身份守卫（如 `disposed`、当前实例比对 `entry.source !== es`、条目是否仍在 Map 中）。

## 5. 本项目高频避坑点

- **EventSource 防扩展劫持**：`web/` 中的 `EventSource` 监听统一使用 `es.addEventListener(...)`，禁止对 `es.onopen` / `es.onerror` 属性直接赋值（规避浏览器扩展 Proxy 劫持触发 `Illegal invocation`）。
- **SSE `error` 事件区分**：监听 `error` 时必须区分服务端命名错误事件（`event instanceof MessageEvent`）与连接级异常（普通 `Event`）。
- **双通道游标边界**（详见 `docs/events-stream.md`）：`streamCursorBySession` 只允许由会话明细 SSE 推进，绝不由用户级 `/api/events` 推进，避免跳过中间 delta。

## 6. 修改后自审清单

完成代码修改后、交付前，逐项核对以下问题：

1. 是否有私有函数的参数在所有调用点都等价于某个闭包/实例状态？
2. 是否有函数显式接收了某状态参数，但其内部或下游调用又隐式读取了同一份外部状态？
3. 同文件内相邻 helper 获取核心状态的方式是否统一？
4. 若改动了通信字段，是否已同步检查 `agent/src/protocol/`、`server/src/protocol/` 与 `web/src/api/types.ts`？
5. 受影响子包的 `check` 与 `test` 是否全部通过？

## 7. Git 提交约定

遵循 Conventional Commits，格式为 `<type>(<scope>): <summary>`，常用 `scope` 为 `web`、`server`、`agent`、`deploy`（例如 `fix(web): ...`、`refactor(server): ...`、`docs(web): ...`）。
