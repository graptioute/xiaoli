# Events Stream 架构说明文档

本文档描述小荔（Xiaoli）当前的端到端实时事件流（Events Stream）架构，覆盖 `agent`、`server`、`web` 三包之间的协议、缓冲、重连、多会话切换保活、双通道去重与异常兜底机制。

> 关联文档：[design.md](./design.md)、[local-dev.md](./local-dev.md)

---

## 1. 概述与设计目标

实时事件流采用 **四层链路 + 双通道 SSE** 模型：

```text
Session Worker (pi SDK)
  ── NDJSON (stdin/stdout) ──▶ Worker Agent
                                 ── Full-Duplex WebSocket ──▶ Control Plane (Server)
                                                                ├─ SSE: GET /api/sessions/:id/events（高频明细流）
                                                                └─ SSE: GET /api/events（用户级轻量生命周期流）
                                                                      ──▶ Browser (Web)
```

### 1.1 双通道 SSE 的设计动机

| 通道 | 端点 | 承载内容 | 连接数量 |
|---|---|---|---|
| 会话明细流 | `GET /api/sessions/:id/events` | `snapshot`、文本/思考增量、工具调用、队列、标题、`error`、`done`、`heartbeat` | 1 条活跃会话流 + 最多 2 条后台运行中保活流 |
| 用户级生命周期流 | `GET /api/events` | `connected`、`session_status`、`session_title`、`heartbeat` | 每标签页常驻 1 条 |

分离原因：
- 避免为侧边栏的每个会话开一条 SSE，将 HTTP/1.1 同源并发连接控制在安全水位内（最多 4 条，低于浏览器 6 连接上限）。
- 保证即使某个后台运行中会话未在前端保活池内（例如刷新页面后原本就在跑、或超出后台上限被 LRU 淘汰），侧边栏状态、标题更新和队列自动发送仍能实时响应。

### 1.2 核心不变量

1. **不中断后台执行**：浏览器关闭/切换 SSE 仅注销 `SseHub` 订阅，不影响 Server ↔ Agent 的 WebSocket 连接，也不中止 Worker 进程。
2. **不丢帧**：Agent 与 Server 分别维护环形缓冲，支持 `epoch + seq` 断点续传；若超出容量或 `epoch` 变化无法补发，则通过 `resumed: false` 通知前端重载 JSONL 历史兜底。
3. **不重复消费**：`streamCursorBySession` 按 `(epoch, seq)` 单调去重；`processedDoneKeyBySession` 按 `epoch:seq` 防止双通道重复触发前端排队消息发送。
4. **不串台**：前端消息、游标、发送锁、rAF 合帧缓冲均按 `sessionId` 严格隔离；关闭中的旧 `EventSource` 均受 `entry.source !== es` / `source !== es` 守卫拦截。
5. **无幽灵流式消息**：非运行状态时强制终止末尾 assistant 消息的 `streaming` 状态；历史重载仅在会话仍在运行且允许保留时才保留本地流式尾消息。

---

## 2. 总体架构图

```mermaid
flowchart TB
  subgraph WorkerHost["Worker 服务器"]
    SP1["Session Worker A (pi AgentSession)"]
    SP2["Session Worker B (pi AgentSession)"]
    subgraph Agent["Worker Agent (agent/)"]
      SM["SessionManager"]
      R_A["Agent EventRing (2000 帧/会话)"]
      EH["EventHub (WS /sessions/:id)"]
      EX["ExitedSession 留痕 (TTL 5 分钟)"]
    end
  end

  subgraph ControlPlane["控制面 (server/)"]
    SSP["SessionConnectionPool (WS 客户端)"]
    WM["WorkerManager (SessionRuntime + 门面)"]
    R_S["Server SessionEventRing (10,000 帧/会话)"]
    HUB["SseHub"]
    CLIENTS["clients (按 sessionId 订阅)"]
    UCLIENTS["userClients (按 userId 订阅)"]
    DB[("MySQL (sessions)")]
  end

  subgraph Browser["浏览器 (web/)"]
    USE_R["useSessionRealtime (双通道编排)"]
    USE_S["useSessionEvents (活跃 1 + 后台运行最多 2)"]
    USE_U["useUserEvents (常驻 1 条)"]
    STORE["useSessionCatalogStore + useSessionChatStore (runtimeBySession)"]
  end

  SP1 <-->|"NDJSON 管道 (上限 1 MiB)"| SM
  SP2 <-->|"NDJSON 管道 (上限 1 MiB)"| SM
  SM --> R_A
  SM --> EX
  R_A --> EH
  SM <--> EH

  EH <-->|"WSS 全双工 /sessions/:id?from_seq=N&epoch=E"| SSP
  SSP --> WM
  WM --> R_S
  WM --> DB
  WM --> HUB
  R_S -->|"断点补发"| CLIENTS
  HUB --> CLIENTS
  HUB --> UCLIENTS

  CLIENTS -->|"SSE GET /api/sessions/:id/events?after_seq=N&epoch=E"| USE_S
  UCLIENTS -->|"SSE GET /api/events"| USE_U
  USE_S --> STORE
  USE_U --> STORE
```

---

## 3. 逐层实现与协议详解

### 3.1 Session Worker 层

相关文件：
- `agent/src/protocol/frames.ts`
- `agent/src/session/session-proc.ts`
- `agent/src/session/runtime/proc-runtime.ts`
- `agent/src/session/runtime/event-mapper.ts`
- `agent/src/session/runtime/model-config.ts`

#### 帧格式（NDJSON）
Agent 与 `session-proc.ts` 通过 `stdin` / `stdout` 传输换行分隔的 JSON 帧，编解码由 `encodeFrame` / `readFrames` 统一处理，单帧上限 `MAX_FRAME_BYTES = 1 MiB`。

- **下行帧 `DownFrame`**（Agent → Session Worker）：`init`、`prompt`、`abort`、`set_model`、`compact`、`shutdown`。
- **上行帧 `UpFrame`**（Session Worker → Agent）：`ready`、`event`、`result`、`log`。

#### 归一化事件映射（`createEventMapper`）

`session-proc.ts` 作为薄入口将 `stdin` 帧交给 `SessionProcRuntime`（`runtime/proc-runtime.ts`），后者订阅 pi SDK 的 `AgentSessionEvent`，经 `createEventMapper()` 归一化为平台统一的 11 种 `EventKind`：

| `EventKind` | 触发来源（pi 事件 / 异常） | 主要 `payload` | 说明 |
|---|---|---|---|
| `status` | `agent_start` | `{ state: 'running' }` | 开始本轮生成 |
| `assistant_delta` | `message_update` (`text_delta`) | `{ text }` | 助手文本增量 |
| `thinking_delta` | `message_update` (`thinking_delta`) | `{ text }` | 思考过程增量 |
| `tool_start` | `tool_execution_start` | `{ call_id, name, args }` | 参数经 `summarizeValue` 摘要化 |
| `tool_update` | `tool_execution_update` | `{ call_id, name }` | 工具执行中通知 |
| `tool_end` | `tool_execution_end` | `{ call_id, name, is_error, duration_ms, result }` | 结果经 `summarizeValue` 摘要化 |
| `queue` | `queue_update` | `{ steering, follow_up }` | pi 内部排队状态 |
| `title` | 标题更新事件 | `{ title }` | 预留/映射会话标题变更 |
| `usage` | 用量统计事件 | 用量对象 | token/成本统计 |
| `error` | `agent_settled` 暂存终态错误 / `prompt` reject | `{ message, retryable }` | 终态错误 |
| `done` | `agent_settled` | `{ aborted }` | 本轮执行结束 |

> **防误报机制**：`createEventMapper()` 会将 `message_end` 中 `stopReason === 'error'` 或 `stopReason === 'length'` 的错误先暂存到 `pendingTerminalError`，直到收到 `agent_settled` 且 `!event.aborted` 时才统一发出 `error` + `done`，避免 pi 自动重试、压缩恢复或截断工具调用恢复期间产生误报。

---

### 3.2 Worker Agent 层

相关文件：
- `agent/src/session/process.ts`
- `agent/src/session/manager.ts`
- `agent/src/protocol/ring.ts`
- `agent/src/routes/events.routes.ts`

#### 进程生命周期与 `epoch` / `seq`
- 每个活跃会话对应一个独立的 `SessionProcess` 实例与子进程，由 `SessionManager` 按 `sessionId` 管理（重复/并发 `ensure` 通过 singleflight 复用同一进程）。
- 每次新建 `SessionProcess` 进程会生成全新的 `epoch = randomUUID()`，该进程内事件序号 `nextSeq` 从 `1` 开始单调递增。
- 会话进程生命周期策略：
  - 启动就绪超时：`READY_TIMEOUT_MS = 30_000`（30s）。
  - 空闲回收：`IDLE_TIMEOUT_MS = 15 * 60_000`（15 分钟，仅 `idle` 状态触发）。
  - 最长生命周期：`MAX_LIFETIME_MS = 12 * 60 * 60_000`（12 小时，仅 `idle` 状态触发）。
  - 退出留痕：`EXITED_TTL_MS = 5 * 60_000`（5 分钟）。进程退出后将 `ring` 和 `summary` 存入 `exited` Map，避免控制面闪断重连立刻收到 404。

#### Agent 环形缓冲（`EventRing`）
- 容量：`RING_CAPACITY = 2000` 帧。
- 核心方法：
  - `push(frame)`：追加事件并更新 `lastSeq`，超出容量时淘汰最旧帧并更新 `droppedThrough`。
  - `has(fromSeq)`：当 `fromSeq > lastSeq` 返回 `true`；当 `fromSeq <= droppedThrough` 返回 `false`；否则检查队首序号 `frames[0].seq <= fromSeq`。
  - `since(fromSeq)`：返回所有 `seq >= fromSeq` 的事件帧。

#### 全双工 WebSocket（`GET /sessions/:id`）
- 查询参数：`from_seq`（正整数）、`epoch`（可选）。
- **原子衔接防漏帧**：连接建立时**同步**完成以下两步，然后再注册消息监听：
  1. 若 `from_seq` 有效、`epoch` 匹配且 `ring.has(from_seq)`，逐帧补发 `ring.since(from_seq)`；否则发送 `session_snapshot`（携带 `summary` 与 `latest_seq`）。
  2. 立即把连接加入 `channels.get(sessionId)` 订阅集合。
- **下行指令**：支持 `prompt`、`abort`、`compact`、`set_model`、`shutdown`，转发前/后均回传 `ack` 帧。
- **心跳与保活**：服务端每 `PING_MS = 15_000`（15s）发一次 WS Ping，未收到 Pong 的死连接会被 `terminate()`。
- **退出处理**：子进程退出时 `onSessionExit` 广播 `worker_exited` 并以状态码 `1000` 正常关闭连接。

---

### 3.3 控制面 Server 层

相关文件：
- `server/src/worker/transport/session-connection.ts`
- `server/src/worker/transport/pending-commands.ts`
- `server/src/worker/transport/health-monitor.ts`
- `server/src/worker/frame-handler.ts`
- `server/src/worker/manager.ts`
- `server/src/worker/sse/ring.ts`
- `server/src/worker/sse/sse-hub.ts`
- `server/src/http/routes/sessions.routes.ts`
- `server/src/domain/sessions.service.ts`

#### 上游 WS 连接池（`SessionConnectionPool` / `SessionConnection` + `PendingCommandTracker`）
- 每个正在运行的会话在控制面维护一条独立的 WS 长连接，**生命周期与浏览器 SSE 完全解耦**。
- 连接状态由显式联合类型 `ConnectionState` 建模（`idle | connecting | open | reconnecting | closed`），命令 `ack` / `result` 超时与清理收敛在 `PendingCommandTracker`。
- 断线重连携带 `from_seq = lastSeq + 1` 和 `epoch`，退避策略为抖动指数退避（上限 15s：`capMs = Math.min(1000 * 2 ** attempt, 15_000)`）。
- 收到 `worker_exited`、关闭码 `1000` 或升级返回 `404` 时停止重连并从连接池移除。
- `updateEpoch(newEpoch)`：发现 Worker 重建（`epoch` 变化）时重置 `lastSeq = 0`、拒绝旧挂起命令、终止旧 socket。
- `AgentHealthMonitor.pollOnce()`：每 `DEFAULT_STATUS_POLL_MS = 10_000`（10s）轮询一次 Agent `/agent/status`：
  - 注册每个会话的 `ownerUserId`（`SessionRuntime` 行内字段），并对非 `failed` 会话自动调用 `attachIfNeeded`。
  - 连续失联超过 `DEFAULT_OFFLINE_THRESHOLD_MS = 30_000`（30s）时，交由 `UpstreamFrameHandler.handleAgentOffline` 将所有活跃流对应的会话标记为 `interrupted`，并向会话 SSE 和用户级 SSE 广播中断状态。

#### Server 环形缓冲（`SessionEventRing`）
- 容量：`RING_CAPACITY = 10_000` 帧（为长时间输出且切走未保活的会话留足续传窗口）。
- 相比 Agent 端增加了 `epoch` 隔离与 `syncEpoch(epoch, baselineSeq)`：当 `epoch` 变化时自动清空旧缓冲并将 `droppedThrough` 与 `lastSeq` 对齐到 `baselineSeq`；`push` 时忽略同 `epoch` 内 `seq <= lastSeq` 的重复帧。

#### 双通道 `SseHub`
- `clients: Map<string, Set<ServerResponse>>`：按 `sessionId` 管理的明细流订阅表。
- `userClients: Map<string, Set<ServerResponse>>`：按 `userId` 管理的生命周期流订阅表。
- 统一 `heartbeatTimer`（`HEARTBEAT_MS = 15_000` ms，已 `.unref()`），向两类订阅表同时推送 `event: heartbeat`。
- `publishEvent(frame)` 推送格式包含 `id: seq`、`event: frame.kind`，JSON data 为：
  `{ sessionId, epoch, seq, kind, payload }`。

#### 对外 SSE 端点 1：`GET /api/sessions/:id/events`
- 鉴权：需登录且验证会话归属，同时调用 `workerManager.registerSessionOwner(session.id, session.user_id)`。
- Query 参数（TypeBox 校验）：`after_seq`（可选整数 `>= 0`）、`epoch`（可选字符串）。
- **先订阅再补发/快照**：先调用 `workerManager.sse.subscribe(session.id, raw)` 并绑定 `request.raw.on('close', unsubscribe)`，再同步处理回放与快照，防止窗口期漏帧。
- **游标优先级**：`Last-Event-ID` 请求头（合法非负整数）优先于 `after_seq` query 参数。
- **续传判定条件**：
  ```ts
  const epochMatches =
    ring.epoch !== null && (queryEpoch === undefined || queryEpoch === ring.epoch)
  const canResume =
    lastSeq !== null &&
    epochMatches &&
    lastSeq <= ring.latestSeq &&
    ring.has(lastSeq + 1)
  ```
- **固定响应顺序**：
  1. 若 `canResume === true`，同步回放 `ring.since(lastSeq + 1)` 中的所有帧（每帧均带 `id: seq` 和 `epoch`）。
  2. **无论是否回放**，都同步发送一条 `event: snapshot`：
     ```json
     {
       "sessionId": "...",
       "status": "running",
       "model": "...",
       "thinking": "...",
       "epoch": "...",
       "latestSeq": 42,
       "resumed": true
     }
     ```

#### 对外 SSE 端点 2：`GET /api/events`
- 鉴权：需登录，按 `getAuth(request).userId` 订阅 `workerManager.sse.subscribeUser(userId, raw)`。
- 连接建立即发送 `event: connected`，数据 `{ at: ISOString }`。
- 推送事件：
  - `event: session_status`：
    ```json
    {
      "sessionId": "...",
      "status": "starting | running | idle | failed | interrupted",
      "kind": "status | done | error | worker_exited | agent_offline",
      "aborted": false,
      "lastError": null,
      "seq": 42,
      "epoch": "...",
      "updatedAt": "..."
    }
    ```
  - `event: session_title`：
    ```json
    {
      "sessionId": "...",
      "title": "新标题",
      "seq": 43,
      "epoch": "...",
      "updatedAt": "..."
    }
    ```

#### 数据库状态流转

| 触发时机 | DB 状态 (`sessions.status`) | `last_error` | 用户级 SSE `kind` |
|---|---|---|---|
| `SessionService.sendMessage` 收到请求 | `starting` | 保持（用户事件发 `null`） | `status` |
| 收到 Agent `status` 事件 | `running`（同时写 `last_run_at`） | 保持 | `status` |
| 收到 Agent `done` 事件 | `idle` | `null` | `done` |
| 收到 Agent `error` 事件 | `failed` | 错误文本 | `error` |
| 收到 `worker_exited`（`exit_code === 0`） | `idle` | `null` | `worker_exited` |
| 收到 `worker_exited`（异常退出） | `interrupted` | `worker exited (...)` | `worker_exited` |
| Agent 失联 ≥ 30s | `interrupted` | `worker agent unreachable` | `agent_offline` |

---

### 3.4 Web 前端层

相关文件：
- `web/src/composables/realtime/useSessionEvents.ts`
- `web/src/composables/realtime/useUserEvents.ts`
- `web/src/composables/realtime/useSessionRealtime.ts`
- `web/src/composables/realtime/streamSync.ts`
- `web/src/composables/realtime/bindRealtimeHandlers.ts`
- `web/src/stores/session/catalog/catalogStore.ts`
- `web/src/stores/session/chat/chatStore.ts`
- `web/src/stores/session/chat/deltaBuffer.ts`
- `web/src/views/chatView/ChatView.vue`
- `web/src/views/chatView/components/NewSessionPanel.vue`
- `web/src/composables/useSmoothStream.ts`
- `web/src/api/types.ts`

#### 连接预算与多流连接池（`useSessionEvents`）

每个浏览器标签页最多维持 **4 条 SSE 连接**：
- `1` 条用户级常驻流（`/api/events`）
- `1` 条当前活跃会话流（`/api/sessions/:activeId/events`）
- 最多 `MAX_BACKGROUND_STREAMS = 2` 条后台运行中保活流

连接池以 `streams: Map<string, StreamEntry>` 管理：
- **切走时决定去留**：若旧会话满足 `shouldKeepAliveInBackground(prevId)`（即 `sendingMessageBySession[id]` 为真，或状态为 `running` / `starting`），保留其连接并刷新 `lastTouchedAt`；否则立即关闭。
- **LRU 淘汰**：先清理非运行中的后台流；若剩余后台流数量超过 `MAX_BACKGROUND_STREAMS = 2`，按 `lastTouchedAt` 升序关闭最久未访问的流。被淘汰的会话自动退回 `/api/events` + 切回时 `after_seq`/`epoch` 续传。
- **切回直接复用**：若目标会话已在 `streams` 中且状态不是 `error` / `idle`，直接复用现有连接，不触发断开重连。
- **自动关闭释放**：
  1. 收到 `snapshot`、`status`、`done` 并调用 store handler 后，立即执行 `maybeReleaseBackgroundStream(targetId)`。
  2. 对 `backgroundIds` 维护响应式 `watch`，在任何非运行终态（如 HTTP 发送失败、`error`、归档、`reset()`）时于下一微任务自动关闭。
  3. 后台流重连失败超过 `MAX_CONSECUTIVE_FAILURES = 5` 或刷新登录态返回未授权时直接释放，避免后台空转。
- **防扩展劫持**：`useSessionEvents` 与 `useUserEvents` 统一使用 `es.addEventListener(...)`，禁止对 `es.onopen` / `es.onerror` 属性直接赋值，规避浏览器扩展 Proxy 劫持 `EventSource` 触发 `Illegal invocation`。

#### 双通道协同、游标与队列去重（`composables/realtime/` + `useSessionChatStore`）

| 状态结构 | 作用 |
|---|---|
| `streamCursorBySession: Map<string, { epoch, seq }>` | 记录每个会话在明细流上处理过的最新 `(epoch, seq)`，用于去重与 `getResumeCursor`。**绝不由 `/api/events` 推进**，避免跳过中间 delta。 |
| `processedDoneKeyBySession: Map<string, string>` | 以 `${epoch}:${seq}`（无 `epoch` 时 `seq:${seq}`）记录已消费过的 `done`，防止明细流和用户级流重复发出 `pendingQueueBySession` 队列消息。 |
| `staleSessions: Set<string>` | 记录后台没有独立 SSE 期间由 `/api/events` 推进了新轮次的会话；切回时先清空旧缓存并强制重载 JSONL 历史。 |
| `needsHistorySyncOnDone: Set<string>` | 当 `snapshot.resumed === false` 且会话仍在运行时置位，在收到 `status` 非运行态或 `done` 时强制重载权威 JSONL 历史。 |
| `sendingMessageBySession: Ref<Record<string, boolean>>` | 按会话隔离的发送锁；`sendingMessage` 为基于 `activeSessionId` 的 computed，互不阻塞。 |

- **双通道去重**：`ChatView.vue` 将 `isSessionStreamOpen(data.sessionId)` 作为 `hasOpenStream` 传给 `handleUserSessionStatus`。凡是已打开独立 SSE（无论前台还是后台保活）的会话，都会跳过用户级流的重复状态与队列处理。
- **队列续发分叉**：
  - 独立 SSE 收到 `done`（`handleDone`）：消息列表是实时完整的，**先同步调用** `flushNextQueuedMessage(sessionId, { markStale: false })` 将状态置为 `starting`、`sendingMessageBySession[id] = true` 并追加用户消息，然后再由 `useSessionEvents` 判断 `maybeReleaseBackgroundStream`，实现后台多轮连续输出不关流。
  - 无独立 SSE、仅 `/api/events` 收到 `done`（`handleUserSessionStatus`）：调用 `flushNextQueuedMessage(sessionId, { markStale: true, boundaryEpoch: data.epoch, boundarySeq: data.seq })`，标记 `staleSessions` 并将游标锚定在上一轮 `done` 边界。

#### 一致性与幽灵流式消息防护

- **`handleSnapshot` 处理逻辑**：
  1. 若 `sendingMessageBySession[id]` 为真而快照仍是 `idle` 且 `latestSeq === 0`，保留 `effectiveStatus = 'starting'`，避免刚发出的请求被旧快照瞬间覆写回 `idle`。
  2. 若 `!isRunningStatus(effectiveStatus)`，立即调用 `stopStreamingTail(sessionId)` 将末尾 assistant 的 `streaming` 置为 `false`。
  3. 更新 `streamCursorBySession`（有 `epoch` 则写入 `{ epoch, seq: latestSeq }`；无 `epoch` 且 `!resumed` 则删除游标）。
  4. 若 `!data.resumed && loadedSessions[id]`：
     - 非运行态且存在 `epoch` 变化、序号差、`hadActiveStreaming` 或 `wasBusyLocally` → 立即调用 `loadSessionMessages(id, { force: true, preserveStreaming: false })`。
     - 运行态且存在上述差异 → 加入 `needsHistorySyncOnDone`，等结束后补拉完整 JSONL。
- **`loadSessionMessages` 尾消息保留条件**：
  只有当 `options?.preserveStreaming !== false` **且** `isRunningStatus(findSessionById(sessionId)?.status)` 时，才保留本地 `streaming: true` 尾消息；否则直接用后端 JSONL 覆盖，彻底消除重复“幽灵”流式消息。

#### 多流 rAF 合帧与平滑渲染

- `web/src/stores/session/chat/deltaBuffer.ts` 与 `useSessionChatStore` 中的 rAF 批处理缓冲使用 `Map<string, DeltaChunk[]>` 按 `sessionId` 分组：
  - 新 part 的首个 chunk 同步写入 store（0ms 响应）。
  - 后续同类型 chunk 合并进对应 `sessionId` 的缓冲，由单个 `requestAnimationFrame` 每帧批量 flush，多条流并发输出时互不干扰。
  - `handleToolStart`、`handleToolEnd`、`handleError`、`handleDone`、`loadSessionMessages`、`sendMessage`、`stopStreamingTail` 均调用 `flushPendingDelta(sessionId)` 仅刷当前会话。
- UI 渲染层通过 `useSmoothStream.ts`（`StreamingMarkdown.vue` 使用）对 `streaming` 文本按帧平滑追赶（`BASE_CHARS_PER_FRAME = 2`、`CATCH_UP_RATIO = 0.14`），并尊重 `prefers-reduced-motion` 及保护 UTF-16 代理对不被截断。

#### 鉴权刷新与退避重连

`useSessionEvents` 与 `useUserEvents` 采用一致的断线恢复流程：
1. 触发连接级 `error`（非 `MessageEvent`）时关闭当前 `EventSource`。
2. 调用 `refreshSession()`：
   - 若返回未授权（`wasRefreshUnauthorized()`）：标记 `error`、调用 `triggerUnauthorized()`（后台流同时关闭释放）。
   - 若刷新成功：重置重试计数并立即重连。
   - 若为网络/临时错误：按 `BACKOFF_DELAYS_MS = [1000, 2000, 5000, 5000, 5000]` ms 退避重试，最多 `MAX_CONSECUTIVE_FAILURES = 5` 次。
3. `useUserEvents` 在断线后重新 `open` 时触发 `onReconnected`，调用 `refreshWorkspacesWithActiveRuns(isSessionStreamOpen)` 拉取所有包含后台运行中（且未开独立 SSE）会话的工作区列表以校正状态。

---

## 4. 典型场景时序图

### 4.1 正常发送消息与全链路流式输出

```mermaid
sequenceDiagram
  participant B as "Browser (web)"
  participant S as "Server (control plane)"
  participant A as "Worker Agent"
  participant W as "Session Worker (pi)"

  B->>S: "POST /api/sessions/:id/messages"
  S->>S: "DB status = starting + publishUser(session_status)"
  S->>A: "POST /sessions (ensure_session)"
  A->>W: "spawn / init (epoch = e1)"
  W-->>A: "ready"
  S<-->A: "WSS /sessions/:id?from_seq=1&epoch=e1"
  S->>A: "prompt frame"
  A-->>S: "ack"
  S-->>B: "202 Accepted"
  W-->>A: "event: status / assistant_delta / tool_* / done"
  A->>A: "分配 seq，写入 EventRing (2000)"
  A-->>S: "WS event (epoch, seq)"
  S->>S: "写入 SessionEventRing (10,000) + 更新 DB"
  S-->>B: "SSE /api/sessions/:id/events (id: seq, epoch)"
  S-->>B: "SSE /api/events (仅 status / done / error / title)"
  B->>B: "pendingDeltas 按 sessionId rAF 合帧渲染"
```

### 4.2 输出中切换会话 → 后台保活 → 完成后自动关闭

```mermaid
sequenceDiagram
  participant UI as "ChatView / SessionStore"
  participant Pool as "useSessionEvents Pool"
  participant S as "Server SSE"

  Note over Pool: "当前活跃 A (status=running)"
  UI->>Pool: "切换到会话 B (activeSessionId = B)"
  Pool->>Pool: "shouldKeepStreamAlive(A) === true"
  Pool->>Pool: "保留 A 在后台池 (更新 lastTouchedAt)"
  Pool->>S: "打开 B 的 SSE (若未在池中)"
  Pool->>Pool: "evictExcessBackgroundStreams (后台上限 2)"
  S-->>Pool: "A 继续推送 assistant_delta"
  Pool-->>UI: "实时更新 messagesBySession[A] (rAF 分组)"
  S-->>Pool: "A 推送 done (epoch=e1, seq=42)"
  Pool->>UI: "handleDone(A) -> 同步检查 pendingQueueBySession[A]"
  alt "A 队列还有下一条消息"
    UI->>UI: "flushNextQueuedMessage(markStale: false)"
    UI->>UI: "sendingMessageBySession[A] = true, status = starting"
    Pool->>Pool: "maybeReleaseBackgroundStream(A) -> 继续保活"
  else "A 队列为空"
    Pool->>Pool: "maybeReleaseBackgroundStream(A) -> 关闭并释放 A 的 SSE"
  end
```

### 4.3 后台流被淘汰或断线重连 → 断点续传与溢出兜底

```mermaid
sequenceDiagram
  participant B as "Browser (web)"
  participant S as "Server (GET /api/sessions/:id/events)"
  participant R as "Server SessionEventRing"

  Note over B: "A 的后台流已因 LRU 或断网关闭，本地游标 (e1, 10)"
  B->>S: "GET /api/sessions/A/events?after_seq=10&epoch=e1"
  S->>R: "校验 epochMatches && 10 <= latestSeq && has(11)"
  alt "命中 ring (可续传)"
    R-->>S: "返回 seq 11..N"
    S-->>B: "逐帧补发 (id: seq, epoch: e1)"
    S-->>B: "snapshot (latestSeq: N, resumed: true)"
    B->>B: "无缝衔接已有流式气泡"
  else "epoch 变更或 ring 溢出 (不可续传)"
    S-->>B: "snapshot (latestSeq: N, resumed: false)"
    alt "status 为非运行终态"
      B->>B: "stopStreamingTail + 强制 loadSessionMessages"
    else "status 仍为 running"
      B->>B: "标记 needsHistorySyncOnDone，结束时重载 JSONL"
    end
  end
```

---

## 5. 关键参数与容量速查表

| 常量 / 参数 | 当前值 | 所在文件 | 说明 |
|---|---|---|---|
| `MAX_FRAME_BYTES` | `1 MiB` | `agent/src/protocol/frames.ts` | Agent ↔ Session Worker 单帧上限 |
| `READY_TIMEOUT_MS` | `30_000` (30s) | `agent/src/session/manager.ts` | 会话子进程启动就绪超时 |
| `IDLE_TIMEOUT_MS` | `900_000` (15m) | `agent/src/session/manager.ts` | `idle` 会话进程空闲回收时间 |
| `MAX_LIFETIME_MS` | `43_200_000` (12h) | `agent/src/session/manager.ts` | 单 worker 最长生命周期 |
| `EXITED_TTL_MS` | `300_000` (5m) | `agent/src/session/manager.ts` | 退出会话留痕 TTL |
| `RING_CAPACITY` (Agent) | `2000` | `agent/src/protocol/ring.ts` | Agent 侧每会话事件环形缓冲 |
| `PING_MS` | `15_000` (15s) | `agent/src/routes/events.routes.ts` | Agent WS Ping 保活间隔 |
| `RING_CAPACITY` (Server) | `10_000` | `server/src/worker/sse/ring.ts` | Server 侧每会话事件环形缓冲 |
| `HEARTBEAT_MS` | `15_000` (15s) | `server/src/worker/sse/sse-hub.ts` | SSE 双通道心跳间隔 |
| `DEFAULT_STATUS_POLL_MS` | `10_000` (10s) | `server/src/worker/transport/health-monitor.ts` | Server 轮询 Agent `/agent/status` 间隔 |
| `DEFAULT_OFFLINE_THRESHOLD_MS` | `30_000` (30s) | `server/src/worker/transport/health-monitor.ts` | Agent 判定离线并标 `interrupted` 阈值 |
| `MAX_BACKGROUND_STREAMS` | `2` | `web/src/composables/realtime/useSessionEvents.ts` | 前端后台保活 SSE 最大数量（LRU 淘汰） |
| `BACKOFF_DELAYS_MS` | `[1000, 2000, 5000, 5000, 5000]` | `web/src/composables/realtime/useSessionEvents.ts` / `useUserEvents.ts` | 前端 SSE 重连退避间隔（ms） |
| `MAX_CONSECUTIVE_FAILURES` | `5` | `web/src/composables/realtime/useSessionEvents.ts` / `useUserEvents.ts` | 连续重连失败上限 |
| `BASE_CHARS_PER_FRAME` / `CATCH_UP_RATIO` | `2` / `0.14` | `web/src/composables/useSmoothStream.ts` | 流式 Markdown 逐帧追赶速率 |

---

## 6. 源码文件索引

### `agent/`
- [frames.ts](../agent/src/protocol/frames.ts)：NDJSON `DownFrame` / `UpFrame` 编解码与大小校验。
- [protocol.ts](../agent/src/protocol/protocol.ts)：控制面 ↔ Agent 帧类型与 `EventKind` 定义。
- [ring.ts](../agent/src/protocol/ring.ts)：Agent 侧 `EventRing`（容量 2000）。
- [session-proc.ts](../agent/src/session/session-proc.ts)：`dist/session/session-proc.js` 薄 CLI 入口（对接 `stdin`/`stdout`/`exit`）。
- [proc-runtime.ts](../agent/src/session/runtime/proc-runtime.ts)：`SessionProcRuntime` 帧分发、并发 `prompt` 追踪与 pi `AgentSession` 生命周期。
- [event-mapper.ts](../agent/src/session/runtime/event-mapper.ts)：pi 事件归一化与终态错误暂存逻辑。
- [model-config.ts](../agent/src/session/runtime/model-config.ts)：运行时模型注册、思考级别与 `init` 模型配置提取。
- [process.ts](../agent/src/session/process.ts)：单个会话子进程句柄 `SessionProcess`、`epoch` / `seq` 分配与状态机。
- [manager.ts](../agent/src/session/manager.ts)：会话进程池 `SessionManager`、singleflight 启动去重、空闲回收与 `ExitedSession` 留痕。
- [shared.ts](../agent/src/session/shared.ts)：跨侧共享的摘要工具与错误文案常量。
- [reader.ts](../agent/src/session/history/reader.ts) / [parser.ts](../agent/src/session/history/parser.ts)：历史 JSONL 安全读取与纯函数归并分页。
- [events.routes.ts](../agent/src/routes/events.routes.ts)：全双工 WS `GET /sessions/:id` 与 `EventHub`。

### `server/`
- [ring.ts](../server/src/worker/sse/ring.ts)：Server 侧 `SessionEventRing`（容量 10,000，`epoch` 同步、`applySnapshot` 基准对齐与 `planResume` 续传决策）。
- [client.ts](../server/src/worker/transport/client.ts)：`AgentClient` 控制面 HTTP 调用封装。
- [pending-commands.ts](../server/src/worker/transport/pending-commands.ts)：`PendingCommandTracker` 下行指令 `ack` / `result` 超时与清理。
- [session-connection.ts](../server/src/worker/transport/session-connection.ts)：`SessionConnectionPool` / `SessionConnection` 上游 WS 显式状态机与重连。
- [health-monitor.ts](../server/src/worker/transport/health-monitor.ts)：`AgentHealthMonitor` Agent 10s 巡检与 30s 离线判定。
- [frame-handler.ts](../server/src/worker/frame-handler.ts)：`UpstreamFrameHandler` 上游帧到 Ring、DB 与双通道 SSE 的投射。
- [sse-hub.ts](../server/src/worker/sse/sse-hub.ts)：`SseHub` 双通道（`sessionChannels` + `userChannels`）、统一事件信封 `formatEventSse` 与心跳。
- [manager.ts](../server/src/worker/manager.ts)：`WorkerManager` 薄门面与单表 `SessionRuntime` 聚合。
- [sessions.service.ts](../server/src/domain/sessions.service.ts)：`sendMessage` 触发 `starting` 状态广播。
- [sessions.routes.ts](../server/src/http/routes/sessions.routes.ts)：`GET /api/events` 与 `GET /api/sessions/:id/events` 续传实现。
- [session-events.test.ts](../server/test/unit/session-events.test.ts)：SSE 断点续传、优先级、`epoch` 失配、ring 溢出与用户隔离单测。
- [session-stream.test.ts](../server/test/unit/session-stream.test.ts)：上游 WS 连接池、重连、命令超时与 `applySnapshot` 单测。
- [worker-runtime.test.ts](../server/test/unit/worker-runtime.test.ts)：`AgentHealthMonitor` 与 `UpstreamFrameHandler` 单测。

### `web/`
- [types.ts](../web/src/api/types.ts)：SSE 信封、快照与用户级事件类型定义。
- [composables/realtime/](../web/src/composables/realtime/)：SSE 实时流一站式目录（单向依赖 `stores/`）。
  - [useSessionRealtime.ts](../web/src/composables/realtime/useSessionRealtime.ts)：双通道 SSE 编排与 `isSessionStreamOpen` 去重接线。
  - [useSessionEvents.ts](../web/src/composables/realtime/useSessionEvents.ts)：多流 SSE 连接池、后台保活、LRU 淘汰与续传。
  - [useUserEvents.ts](../web/src/composables/realtime/useUserEvents.ts)：用户级常驻 SSE 订阅与断线重连刷新。
  - [streamSync.ts](../web/src/composables/realtime/streamSync.ts) / [bindRealtimeHandlers.ts](../web/src/composables/realtime/bindRealtimeHandlers.ts)：纯游标、`CacheSyncState` 与快照补拉决策函数、双通道事件绑定。
- [stores/session/](../web/src/stores/session/)：纯粹的原生多 Pinia Store（对 `composables/` 零依赖）。
  - [catalogStore.ts](../web/src/stores/session/catalog/catalogStore.ts)：会话目录、选中态、CRUD 与工作区引导。
  - [chatStore.ts](../web/src/stores/session/chat/chatStore.ts)：`runtimeBySession` 单会话聚合状态、历史分页、发送锁、本地待发队列与切会话同步。
  - [deltaBuffer.ts](../web/src/stores/session/chat/deltaBuffer.ts)：无反向回调的纯 rAF 批处理增量缓冲。
  - [messageOps.ts](../web/src/stores/session/chat/messageOps.ts)：纯消息与 `AssistantPart` 操作（`findLast` 工具回填、幽灵流式气泡过滤、翻页去重）。
  - [types.ts](../web/src/stores/session/types.ts) / [utils.ts](../web/src/stores/session/utils.ts)：核心类型（含 `CacheSyncState` 三态）与纯工具函数。
- [session-core.test.ts](../web/test/session-core.test.ts)：纯内核模块（`streamSync`、`deltaBuffer`、`messageOps`）零依赖单测。
- [ChatView.vue](../web/src/views/chatView/ChatView.vue)：双通道 SSE 接线与 `isSessionStreamOpen` 去重注入。
- [NewSessionPanel.vue](../web/src/views/chatView/components/NewSessionPanel.vue)：新会话面板仅受 `creatingSession` 锁定。
- [useSmoothStream.ts](../web/src/composables/useSmoothStream.ts)：前端文本流平滑追赶渲染。
