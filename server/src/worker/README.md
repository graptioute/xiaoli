# `server/src/worker` 模块说明

本目录是控制面（`server/`）与 Worker Agent 通信及向浏览器推送实时 SSE 的核心运行层。跨 `agent/`、`server/`、`web/`
三端的完整端到端协议与容量说明见 [docs/events-stream.md](../../../docs/events-stream.md)。

---

## 1. 职责与依赖边界

- **向上**：通过 HTTP（控制操作、历史消息拉取、健康巡检）与全双工 WebSocket（事件流 + 下行指令 `ack`/`result`）对接 Worker
  Agent。
- **向内**：将上游帧同步落库到 MySQL（`sessions` 表状态与错误），并维护每会话的内存运行态（归属用户、事件环形缓冲、已应用模型）。
- **向下**：通过双通道 `SseHub` 向浏览器推送高频会话明细流（`/api/sessions/:id/events`）和轻量用户级生命周期流（
  `/api/events`）。
- **核心原则**：上游 WS 连接生命周期与浏览器 SSE 订阅完全解耦，前端切页、关闭标签页或临时断网均不中断后台执行。

---

## 2. 目录结构与模块依赖（DAG）

```text
server/src/worker/
├── manager.ts                 # 唯一对外门面 + SessionRuntime 单表聚合
├── frame-handler.ts           # 中枢投射：上游帧 → Ring + DB + SSE
├── transport/                 # 上游通信（零 DB、零 SSE 依赖）
│   ├── client.ts              #   AgentClient：HTTP 控制面请求封装
│   ├── health-monitor.ts      #   AgentHealthMonitor：10s 巡检 + 30s 离线判定
│   ├── pending-commands.ts    #   PendingCommandTracker：WS 命令 ack/result 超时追踪
│   └── session-connection.ts  #   SessionConnectionPool：WS 五态状态机 + 退避重连
└── sse/                       # 下游缓冲与推送（零 DB、零 WS 依赖）
    ├── ring.ts                #   SessionEventRing：10,000 帧环形缓冲 + planResume
    └── sse-hub.ts             #   SseHub：session/user 双通道广播 + 统一信封格式
```

```mermaid
flowchart TD
  HTTP["sessions.routes.ts / sessions.service.ts"] --> WM["manager.ts (WorkerManager)"]
  HTTP -.->|"formatSse / formatEventSse"| HUB["sse/sse-hub.ts (SseHub)"]

  WM --> FH["frame-handler.ts (UpstreamFrameHandler)"]
  WM --> CLIENT["transport/client.ts (AgentClient)"]
  WM --> HM["transport/health-monitor.ts (AgentHealthMonitor)"]
  WM --> POOL["transport/session-connection.ts (SessionConnectionPool)"]
  WM --> RING["sse/ring.ts (SessionEventRing)"]
  WM --> HUB

  HM --> CLIENT
  POOL --> PC["transport/pending-commands.ts (PendingCommandTracker)"]
  FH --> RING
  FH --> HUB
  FH --> DB[("sessions.repo.ts (MySQL)")]
```

> **依赖约束**：`transport/` 与 `sse/` 彻底互不依赖，所有跨模块引用保持严格单向无环（DAG），不设 `index.ts` 桶文件。

---

## 3. 核心设计与关键不变量

### 3.1 `SessionRuntime` 单表聚合

`WorkerManager` 通过单张 `runtimes = new Map<string, SessionRuntime>()` 聚合每会话运行态，避免多张平行 Map 清理不同步：

- `ownerUserId`：会话归属用户 ID，供用户级 `/api/events` 定向推送。
- `ring`：该会话的 `SessionEventRing` 实例，供 SSE 断点续传使用。
- `appliedModel`：当前 Worker 进程已确认生效的 `{ epoch, key }`，避免复用进程时重复发 `set_model`。

### 3.2 `SessionConnection` 显式五态状态机

[session-connection.ts](./transport/session-connection.ts) 以可辨识联合类型 `ConnectionState` 显式表达 WS 生命周期，配合
`isActiveSocket(ws)` 拦截淘汰 socket 的迟到回调：

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> connecting: ensureConnected / openSocket
  connecting --> open: open 事件
  connecting --> idle: 非 404 异常 / updateEpoch
  connecting --> closed: 404 / close() / worker_exited
  open --> idle: updateEpoch / 异常 close
  open --> closed: close(1000) / close() / worker_exited
  idle --> reconnecting: 异常断开后 scheduleReconnect
  reconnecting --> idle: 退避到期 / ensureConnected
  reconnecting --> closed: close()
  closed --> [*]
```

- **永久关闭不重连**：遇到 HTTP `404`、WS 关闭码 `1000`、`worker_exited` 或主动 `close()` 时进入 `closed` 终态，并显式通知连接池移除条目。
- **退避重连**：异常断线采用抖动指数退避（`min(1000 * 2^attempt, 15_000)` + 100ms 基础抖动）。
- **防未捕获异常**：`detachSocket` 统一先 `removeAllListeners()` 再挂空 `error` 监听，最后 `close(1000)` 或 `terminate()`。

### 3.3 上下游双游标分工（互不耦合）

| 维护方                              | 用途                                                 | 关键机制                                              |
|-------------------------------------|------------------------------------------------------|-------------------------------------------------------|
| `SessionConnection`（`transport/`） | 构造上游 WS 重连 URL `?from_seq=lastSeq+1&epoch=...` | 收到 `event` 时按 `(epoch, seq)` 去重并推进 `lastSeq` |
| `SessionEventRing`（`sse/`）        | 服务浏览器 SSE 断点续传（`planResume`）              | 容量 10,000；区分 `syncEpoch` 与 `applySnapshot`      |

> **关键细节**：`syncEpoch(epoch)` 仅在 `epoch` 变化时重置（用于 `sendMessage`）；而 `applySnapshot(epoch, latestSeq)` 即使在
> **同 `epoch`** 下，只要远端 `latestSeq > lastSeq` 也会清空旧帧并推进 `droppedThrough = latestSeq`
> ，防止控制面重启后复用长跑会话时对已丢失区间误判为可续传。

### 3.4 下行指令双模式（`PendingCommandTracker`）

- `sendAndWaitAck`：仅等待 Agent 返回 `ack`（用于 `prompt`、`abort` 等流式异步指令）；若后续收到失败的 `result` 帧，由
  `UpstreamFrameHandler` 记录 `warn` 日志。
- `sendAndWaitResult`：等待 `ack` 与 `result` 终态回执（用于 `set_model` 等需同步确认生效的指令），内部使用单个总超时定时器覆盖整个生命周期。

### 3.5 健康巡检与离线兜底（`AgentHealthMonitor`）

- 默认每 `10s` 调用一次 `/agent/status`，登记存量会话的 `ownerUserId`，并对非 `failed` 会话调用 `attachIfNeeded`（统一经
  `getOrCreate(...).ensureConnected()` 确保 `idle`/`reconnecting` 连接也会恢复）。
- 距离最近一次健康响应连续失联达 `30s` 时，每次故障周期仅触发一次 `onAgentOffline`，将所有活跃会话标记为 `interrupted`
  并广播中断状态；恢复健康后自动复位。
- `stop()` 会置位 `stopped`，在途的 `await getStatus()` 返回后会被直接忽略。

---

## 4. 关键流程速览

| 流程         | 入口                                      | 主步骤                                                                                                                    |
|--------------|-------------------------------------------|---------------------------------------------------------------------------------------------------------------------------|
| 发送消息     | `WorkerManager.sendMessage`               | 登记归属 → `ensureSession` → `ring.syncEpoch` + `ensureConnected` → 复用且模型变化时 `set_model` → 下发 `prompt` 等 `ack` |
| 在线切模型   | `WorkerManager.syncLiveModel`             | 下发 `set_model` 等 `result` → 记录 `appliedModel`（若会话进程 404 则静默返回）                                           |
| SSE 接入续传 | `sessions.routes.ts`                      | 先订阅 `SseHub` → 调用 `ring.planResume(lastSeq, queryEpoch)` → 按 `formatEventSse` 回放缺口帧 → 发送 `snapshot`          |
| 进程退出     | `UpstreamFrameHandler.handleWorkerExited` | 清空 `appliedModel` → `exit_code === 0` 落 `idle` 否则落 `interrupted` → 广播明细 `status` 与用户 `session_status`        |
| Agent 离线   | `UpstreamFrameHandler.handleAgentOffline` | 对所有活跃会话落 `interrupted` → 广播明细 `status` 与用户 `session_status`（`kind: 'agent_offline'`）                     |

---

## 5. 关键常量速查

| 常量                           | 默认值         | 所在文件                      | 说明                           |
|--------------------------------|----------------|-------------------------------|--------------------------------|
| `DEFAULT_STATUS_POLL_MS`       | `10_000` (10s) | `transport/health-monitor.ts` | Agent `/agent/status` 轮询间隔 |
| `DEFAULT_OFFLINE_THRESHOLD_MS` | `30_000` (30s) | `transport/health-monitor.ts` | 判定 Agent 离线的连续失联阈值  |
| `RING_CAPACITY`                | `10_000`       | `sse/ring.ts`                 | 每会话事件环形缓冲上限         |
| `HEARTBEAT_MS`                 | `15_000` (15s) | `sse/sse-hub.ts`              | 双通道 SSE 心跳间隔            |

---

## 6. 单元测试与验证

| 测试文件                                                         | 覆盖重点                                                                                                                                  |
|------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------|
| [session-stream.test.ts](../../test/unit/session-stream.test.ts) | WS 建连/收发/去重、断线续传、`worker_exited` 与 404 不重连、命令超时/关闭清理、`attachIfNeeded` 切 `epoch` 重连、`applySnapshot` 基准对齐 |
| [session-events.test.ts](../../test/unit/session-events.test.ts) | SSE 断点续传、`Last-Event-ID` 优先级、`epoch` 失配与 Ring 溢出兜底、用户级事件隔离与 `SseHub` 退订清理                                    |
| [worker-runtime.test.ts](../../test/unit/worker-runtime.test.ts) | `AgentHealthMonitor` 离线阈值/复位/停止守卫、`UpstreamFrameHandler` 事件投射、`session_snapshot`、`worker_exited` 与 `handleAgentOffline` |

```bash
npm run check:server        # 类型检查
npm run build:server        # 编译输出到 server/dist
npm --prefix server test    # 运行全部单元测试（含本地 WS 回环测试）
```
