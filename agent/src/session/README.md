# `agent/src/session` 模块说明

本目录负责 Worker Agent 侧的会话子进程托管、降权子进程运行面（包装 pi SDK）以及只读历史消息解析。跨 `agent/`、`server/`、`web/` 三端的完整端到端协议与容量说明见 [docs/events-stream.md](../../../docs/events-stream.md)。

---

## 1. 运行边界与目录结构

目录按三个独立边界分层，避免守护进程侧、子进程 SDK 侧与只读历史侧互相耦合：

```text
agent/src/session/
├── manager.ts               # Agent 侧：会话进程池（singleflight 启动去重、上限、回收、退出留痕）
├── process.ts               # Agent 侧：单会话子进程句柄（sudo run-worker、epoch/seq、状态与 EventRing）
├── session-proc.ts          # 子进程薄入口（仅对接 stdin/stdout/exit，保持 dist/session/session-proc.js 不变）
├── runtime/                 # 子进程运行面（运行在 xiaoli-u-* 独立进程，依赖 pi SDK）
│   ├── proc-runtime.ts      #   SessionProcRuntime：帧调度、并发 prompt 追踪与生命周期（可单测）
│   ├── event-mapper.ts      #   createEventMapper：pi 事件 → 平台 EventKind 归一化与终态错误暂存
│   └── model-config.ts      #   运行时模型注册、思考级别归一化与 init 模型配置提取
├── history/                 # 只读离线历史（供 HTTP GET /sessions/:id/messages 调用）
│   ├── reader.ts            #   安全文件读取（realpath 符号链接防逃逸 + 大小限制）
│   └── parser.ts            #   纯函数：活跃分支还原、消息归并、错误截断与 before 游标分页
└── shared.ts                # 跨侧共享的纯工具（summarizeValue）与错误文案常量
```

```mermaid
flowchart TD
  HTTP["routes/sessions.routes.ts & http/server.ts"] --> SM["manager.ts (SessionManager)"]
  HTTP --> HR["history/reader.ts"]
  SM --> SP["process.ts (SessionProcess)"]
  SP -.->|"sudo run-worker (NDJSON stdin/stdout)"| ENTRY["session-proc.ts"]
  ENTRY --> RT["runtime/proc-runtime.ts (SessionProcRuntime)"]
  RT --> EM["runtime/event-mapper.ts"]
  RT --> MC["runtime/model-config.ts"]
  EM --> SH["shared.ts"]
  HR --> HP["history/parser.ts"]
  HP --> SH
```

> **部署路径约束**：[deploy/dev/worker/bin/run-worker](../../../deploy/dev/worker/bin/run-worker) 默认执行 `/opt/xiaoli/app/dist/session/session-proc.js`，因此 `session-proc.ts` 必须保留在 `agent/src/session/` 根目录作为极薄 CLI 入口。
> **依赖约束**：`manager.ts` / `process.ts` 不依赖 pi SDK 与 `runtime/`；`history/` 不反向依赖 `runtime/`；所有模块引用保持严格单向无环（DAG），不设 `index.ts` 桶文件。

---

## 2. 核心设计与关键不变量

### 2.1 `SessionManager` 并发 `ensure` 去重（singleflight）
- `pendingStarts` 按 `sessionId` 缓存正在启动中的 Promise：并发请求不会拉起第二个子进程，后到者等待就绪后统一返回 `{ ...result, reused: true }`。
- 仅在子进程真正进入 `ready` 态后退出，才写入 `exited` 留痕（TTL 5 分钟）并广播 `exit`；若在 `start()` / `waitReady()` 阶段失败，`catch` 分支会自动关闭进程并移除占位，不产生假墓碑，允许立刻重试。
- `reap()` 周期性清理过期 `exited` 留痕，并仅回收处于 `ready` + `idle` 且超出空闲或最长存活阈值的会话。

### 2.2 `SessionProcess` 阶段状态与错误透传
- 内部使用显式五阶段联合类型 `ProcessPhase = 'created' | 'starting' | 'ready' | 'stopping' | 'exited'`。
- 捕获 `child.on('error')`，避免 `sudo` / `run-worker` 启动失败打崩 Agent 主进程。
- `waitReady()` 使用统一 `cleanup()` 清理定时器与 `ready` / `exit` 监听；若子进程在退出前返回 `result(req_id: 'init', ok: false, error)`，拒绝异常会优先透传真实初始化原因。
- `applyEventState()` 在 `status` 事件中同步 `running` / `idle`，在 `done` 事件中回到 `idle`；不再让普通 `result(ok: true)`（如 `set_model` / `abort`）覆写运行状态。

### 2.3 `SessionProcRuntime` 并发 `prompt` 追踪
- 使用 `activePrompts = new Set<Promise<void>>()` 替代单变量 `inflight`，修复运行中插入 `steer` / `follow_up` 时先结束的任务误清空追踪状态的问题。
- `set_model` 在 `activePrompts.size > 0` 时明确拒绝；`shutdown` 等待 `Promise.allSettled([...activePrompts])` 后再 `dispose()` 并退出。
- `init` 成功后只发 `ready` 帧；重复 `init` 被拒绝，避免覆盖句柄或泄漏事件订阅。
- `runtime/event-mapper.ts` 将 `message_end` 中的 `error` / `length` 暂存至 `agent_settled`（且非 `aborted`）才发出，避免自动重试或截断恢复期间误报。

### 2.4 `history/` 安全读取与纯函数归并
- `reader.ts` 先经 `resolveSessionFilePath` 校验路径段与 `.jsonl` 后缀，再经 `realpath` 校验目标位于 `sessionsRoot` 内并限制单文件上限 `50 MiB`。
- `parser.ts` 沿最后一条节点 `parentId` 回溯活跃分支（保留 compaction 之前历史），按 SLAP 拆分为 `reduceHistoryEntries`、`appendAssistantEntry`、`appendToolResultEntry`、`finalizeAssistant` 与 `paginateMessages`。

---

## 3. 关键常量速查

| 常量 | 默认值 | 所在文件 | 说明 |
|---|---|---|---|
| `READY_TIMEOUT_MS` | `30_000` (30s) | `manager.ts` | 会话子进程启动就绪超时 |
| `IDLE_TIMEOUT_MS` | `900_000` (15m) | `manager.ts` | `idle` 会话空闲回收时间 |
| `MAX_LIFETIME_MS` | `43_200_000` (12h) | `manager.ts` | 单 worker 最长生命周期 |
| `EXITED_TTL_MS` | `300_000` (5m) | `manager.ts` | 已退出会话留痕 TTL |
| `MAX_HISTORY_FILE_BYTES` | `50 MiB` | `history/reader.ts` | 历史 JSONL 文件读取上限 |
| `DEFAULT_SUMMARIZE_LIMIT` | `2048` | `shared.ts` | 工具参数/结果摘要字符上限 |

---

## 4. 单元测试与验证

| 测试文件 | 覆盖重点 |
|---|---|
| [session-manager.test.ts](../../test/session-manager.test.ts) | 并发 `ensure` 去重、启动失败清理不留假墓碑、`maxSessions` 上限、退出留痕 TTL 与 `reap()` |
| [session-proc.test.ts](../../test/session-proc.test.ts) | `createEventMapper` 映射与终态错误暂存、`SessionProcRuntime` 生命周期与并发 `steer` 期间拒绝切模型 |
| [model-config.test.ts](../../test/model-config.test.ts) | 同 provider 多模型累积注册、思考级别归一化与 `extractInitModelConfig` |
| [history.test.ts](../../test/history.test.ts) | 活跃分支归并、`isLiveRunning` 工具状态、游标分页与路径/符号链接逃逸防护 |
| [session-stream.test.ts](../../test/session-stream.test.ts) | 全双工 WS 协议与 `/agent/status`（使用本地回环端口） |

```bash
npm run check:agent         # 类型检查
npm run build:agent         # 编译输出到 agent/dist（含 dist/session/session-proc.js）
npm --prefix agent test     # 运行全部单元测试
```
