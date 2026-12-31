# 小荔（Xiaoli）权限模式详细架构方案

> **适用范围**：`agent/`（Worker 运行面）、`server/`（控制面）、`web/`（前端单页应用）  
> **参考架构**：DeepSeek Harness（`dsh-permission-presets` / `dsh-sandbox-policy` / `dsh-sandbox` / `dsh-fs-sandbox` / `dsh-user-approval` / `dsh-experimental-auto-review`）  
> **当前落地状态**：Phase 1（双旋钮预设、pi SDK 扩展拦截、规范路径围栏、四层双向审批闭环、审计表与前端 UI）已落地；Phase 2（Linux `bwrap` 进程沙箱与按次提权协议）及 Phase 3（MCP 细粒度权限与自动审查）纳入平滑演进设计。  
> **关联文档**：[design.md](./design.md)、[events-stream.md](./events-stream.md)

---

## 1. 设计目标与核心原则

### 1.1 解决的问题
小荔已通过每用户独立 Unix 账号（`xiaoli-u-*` + `sudo run-worker`）建立了**跨用户隔离**，但在**单用户内部**缺少会话级的工具边界与人工确认机制：
- Agent 调用 `write`/`edit` 或 `bash` 时，可能越界修改用户的其他 Workspace、`agent/auth.json` 或 `sessions/*.jsonl`；
- 用户在规划、代码审查或探索阶段缺乏“只读护栏”，容易触发非预期的文件改写或高危命令；
- 多标签页、后台运行会话、页面刷新及控制面/Worker 跨机部署场景下，需要可靠且不丢状态的人工审批机制。

### 1.2 五项架构不变量（对齐 dsh）
1. **双正交旋钮 + 预设解耦**：执行层只消费两个正交旋钮 `SandboxMode` 与 `ApprovalPolicy`；面向用户的 `PermissionPreset` 仅表达选择意图并负责展开写入旋钮。
2. **会话级固定（Pinning）**：权限配置在创建会话时固定落库；后续更改全局/用户默认预设绝不回溯影响存量会话。
3. **默认安全拒绝（Fail-Closed）**：无审批通道、审批超时、客户端断连、策略为 `never` 或沙箱后端不可用时，一律阻断执行，绝不静默降级放行。
4. **单次最小授权（One-shot Grant）**：人工批准仅对当次工具调用生效（`allowed-once`），不永久放宽会话模式；所有审批请求与结算成对落审计表。
5. **非侵入式底座集成**：完全通过 `@earendil-works/pi-coding-agent` 的原生 `extensionFactories`、`tool_call`、`before_agent_start` 与工具包装接口实现，不魔改 pi SDK，不破坏跨包隔离。

---

## 2. 总体分层架构与安全边界

### 2.1 四层端到端架构图

```mermaid
flowchart TB
  subgraph Web["Browser (web/)"]
    UI["PermissionSelector / ApprovalPromptCard / SidebarPanel"]
    RT["useSessionRealtime (useSessionEvents + useUserEvents)"]
    STORE["catalogStore + chatStore (runtimeBySession)"]
  end

  subgraph Server["Control Plane (K3s / server/)"]
    HTTP["REST Routes (PATCH permission / POST approval / SSE)"]
    SVC["SessionService + permissions.ts"]
    WM["WorkerManager (SessionRuntime 单表聚合)"]
    FH["UpstreamFrameHandler"]
    SSE["SseHub (sessionChannels + userChannels)"]
    DB[("MySQL (sessions + approval_events)")]
  end

  subgraph AgentHost["Worker 服务器 (agent/)"]
    WS["EventHub (WS /sessions/:id)"]
    SP["SessionProcess (pendingApprovals 追踪 + EventRing)"]
    subgraph Proc["Session Worker 进程 (xiaoli-u-*)"]
      PR["SessionProcRuntime"]
      PERM["PermissionRuntime + ApprovalGate"]
      EXT["pi PermissionExtension (tool_call / before_agent_start)"]
      PI["pi AgentSession (read / edit / write / bash)"]
      BWRAP["Phase 2: bwrap / Landlock 沙箱包装器"]
    end
  end

  UI --> STORE
  RT <--> STORE
  UI -->|"REST"| HTTP
  HTTP --> SVC
  SVC --> DB
  SVC --> WM
  WM <--> FH
  FH --> DB
  FH --> SSE
  SSE -->|"SSE 明细流 + /api/events"| RT

  WM <-->|"WSS 全双工"| WS
  WS <--> SP
  SP <-->|"NDJSON stdin/stdout"| PR
  PR --> PERM
  PERM <--> EXT
  EXT <--> PI
  PI -.->|"Phase 2"| BWRAP
```

### 2.2 双层纵深防御边界

| 防线层级 | 保护范围 | 实施载体 | 失效语义 |
|---|---|---|---|
| **第一层：OS 账号隔离（既有）** | 跨用户数据、宿主机系统文件、root 权限 | `xiaoli-u-*` Unix 账号 + `0750/0770` + `run-worker` | 内核强制拒绝 |
| **第二层：会话工具围栏（Phase 1 已落地）** | 单用户内跨 workspace 写入、`.pi/extensions`、只读态写/命令拦截 | pi `tool_call` 扩展 + `realpath` 路径围栏 + `ApprovalGate` | `block: true` + `[sandbox-denied]` |
| **第三层：OS 进程沙箱（Phase 2 规划）** | `bash` 子进程任意文件写副作用、遮蔽同用户 `agent/auth.json` 与 `sessions/` | Linux `bwrap`（Bubblewrap）/ Landlock 挂载命名空间 | `SANDBOX_UNAVAILABLE`（拒绝执行） |

---

## 3. 权限领域模型与状态机

### 3.1 双旋钮与命名预设映射
定义在 [permissions.ts](../server/src/domain/permissions.ts) 与 [permission-runtime.ts](../agent/src/session/runtime/permission-runtime.ts)：

```ts
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type ApprovalPolicy = 'ask' | 'never'
export type PermissionPreset = 'read-only' | 'workspace-write' | 'danger-full-access'
export type EffectivePermissionPreset = PermissionPreset | 'custom'
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
export type ApprovalDecision = 'allow_once' | 'reject'
```

| 预设 (`PermissionPreset`) | `sandbox_mode` | `approval_policy` | `read` / 只读工具 | `write` / `edit` | `bash`（Phase 1） | `bash`（Phase 2） |
|---|---|---|---|---|---|---|
| `read-only` | `read-only` | `ask` | 放行 | 挂起审批 | 挂起审批 | `bwrap` 全盘只读，需提权审批 |
| `workspace-write`（默认） | `workspace-write` | `ask` | 放行 | 工作区内放行；越界或 `.pi/extensions` 挂起审批 | 放行（提示词约束） | `bwrap` 仅当前 cwd 可写，越界需提权审批 |
| `danger-full-access` | `danger-full-access` | `never` | 放行 | 放行 | 放行 | 无 `bwrap`，受 `xiaoli-u-*` OS 边界保护 |
| `custom`（只读派生） | 任意非预设组合 | 任意非预设组合 | 按实际旋钮 | 按实际旋钮 | 按实际旋钮 | 按实际旋钮 |

**`EffectivePermissionPreset` 推导规则**（`deriveEffectivePermissionPreset`）：
1. 若存储的 `permission_preset` 对应的标准旋钮组合与当前 `(sandbox_mode, approval_policy)` 一致，保留原预设名（保留用户意图）；
2. 否则按标准预设表顺序匹配首个一致项；
3. 均不匹配时返回 `'custom'`（前端只读展示，不可作为切换目标，但可从它切回标准预设）。

### 3.2 单次审批生命周期状态机

```mermaid
stateDiagram-v2
  [*] --> Evaluating: "pi tool_call 触发"
  Evaluating --> Allowed: "命中免审规则"
  Evaluating --> DeniedNever: "需审批且 approval_policy=never"
  Evaluating --> Pending: "approval_policy=ask -> 发射 approval_requested"

  Pending --> AllowedOnce: "用户点击仅本次允许 (allowed-once)"
  Pending --> Rejected: "用户点击拒绝 / 策略切为 never (rejected)"
  Pending --> Cancelled: "用户 abort / shutdown / signal 中止 (cancelled)"
  Pending --> Unavailable: "超时 10m 无响应 (unavailable)"

  AllowedOnce --> [*]: "发射 approval_resolved -> 工具执行一次"
  Rejected --> [*]: "发射 approval_resolved -> 返回 block + [sandbox-denied]"
  Cancelled --> [*]: "发射 approval_resolved -> 返回 block + [sandbox-denied]"
  Unavailable --> [*]: "发射 approval_resolved -> 返回 block + [sandbox-denied]"
  DeniedNever --> [*]: "直接返回 block + [sandbox-denied]"
  Allowed --> [*]: "工具直接执行"
```

---

## 4. 数据模型与持久化设计

迁移文件：[0006_session_permissions.ts](../server/src/store/migrations/0006_session_permissions.ts)，注册于 [migrator.ts](../server/src/store/migrator.ts)，类型定义于 [schema.ts](../server/src/store/schema.ts)。

```mermaid
erDiagram
  users ||--o{ sessions : owns
  workspaces ||--o{ sessions : contains
  sessions ||--o{ approval_events : audits
  users ||--o{ approval_events : owns

  sessions {
    bigint id PK
    bigint user_id FK
    bigint workspace_id FK
    varchar status
    varchar permission_preset "DEFAULT workspace-write"
    varchar sandbox_mode "DEFAULT workspace-write"
    varchar approval_policy "DEFAULT ask"
  }

  approval_events {
    bigint id PK "Snowflake"
    varchar approval_id UK "Worker UUID 幂等键"
    bigint session_id FK
    bigint user_id FK
    varchar tool_name
    varchar tool_call_id
    varchar requested_mode "NULLABLE"
    json args_summary_json "脱敏参数摘要"
    text reason
    varchar outcome "pending | allowed-once | rejected | cancelled | unavailable"
    datetime created_at
    datetime decided_at "NULLABLE"
  }
```

**持久化关键约定**：
- **幂等写入**：[approvals.repo.ts](../server/src/store/repositories/approvals.repo.ts) 的 `tryInsertApprovalEvent` 利用 `uk_approval_events_approval_id` 捕获 `ER_DUP_ENTRY`，防止 WS 断线补发重复写入审计记录。
- **单向结算**：`updateApprovalOutcome` 仅更新 `outcome = 'pending'` 的行，保证已结算记录不可被并发回调覆写。
- **孤儿清理**：Worker 异常退出、`done` 结束或 Agent 失联超 30s 时，调用 `cancelPendingApprovalsForSession` 将该会话所有残留 `pending` 记录批量收口为 `cancelled`。

---

## 5. 端到端通信协议与实时同步设计

三端协议文件严格一一对应：[protocol.ts](../agent/src/protocol/protocol.ts)、[frames.ts](../agent/src/protocol/frames.ts)、[protocol.ts](../server/src/protocol/protocol.ts)、[types.ts](../web/src/api/types.ts)。

### 5.1 跨层控制与事件帧总表

| 链路 | 方向 | 帧 / 接口 | 载荷关键字段 | 语义与保障 |
|---|---|---|---|---|
| Web ↔ Server | REST | `POST /api/workspaces/:id/sessions` | `permissionPreset?` | 创建时固定写入预设与双旋钮 |
| Web ↔ Server | REST | `PATCH /api/sessions/:id/permission` | `{ preset }` | 鉴权 → 禁归档/禁运行中(409) → 热同步 Worker → 写 DB → 双通道广播 |
| Web ↔ Server | REST | `POST /api/sessions/:id/approvals/:approvalId` | `{ decision: 'allow_once' \| 'reject' }` | 校验归属与未决存在性（已过期/已处理返 409）→ 下发 Worker |
| Server → Agent | HTTP | `POST /sessions` (`EnsureSessionBody`) | `permission_config` | 新建 Worker 进程时经 `init` 帧注入 |
| Server ↔ Agent ↔ Worker | WSS / NDJSON | `set_permission` | `req_id, permission_config` | 空闲时热更新；运行中拒绝；`WorkerManager` 按 `(epoch, cacheKey)` 防漂移补发 |
| Server ↔ Agent ↔ Worker | WSS / NDJSON | `approval_response` | `req_id, approval_id, outcome` | 唤醒挂起的 `ApprovalGate` Promise，不存在返回错误 |
| Worker → Agent → Server → Web | NDJSON / WSS / 明细 SSE | `event: approval_requested` | `approval_id, call_id, tool_name, args_summary, target_mode?, reason, created_at, expires_at` | 进入 Agent/Server 环形缓冲，带 `(epoch, seq)` |
| Worker → Agent → Server → Web | NDJSON / WSS / 明细 SSE | `event: approval_resolved` | `approval_id, call_id, outcome` | 通知所有标签页同步收起审批卡片 |
| Server → Web | 明细 SSE / 用户 SSE | `permission_changed` / `session_permission` | `sessionId, preset, sandboxMode, approvalPolicy, effectivePreset` | 多标签页实时同步权限模式 |
| Server → Web | 用户级 SSE `/api/events` | `session_approval` | `sessionId, pendingCount, updatedAt` | 驱动侧边栏「待审批」琥珀色脉动提示；**绝不推进明细游标** |
| Server → Web | 明细 SSE 建连首帧 | `snapshot` | `permission, pendingApprovals[]` | 刷新、断线重连、LRU 淘汰切回时权威恢复挂起审批 |

### 5.2 端到端审批与断线恢复时序

```mermaid
sequenceDiagram
  participant B as "Browser (Web)"
  participant S as "Server (Control Plane)"
  participant A as "Worker Agent"
  participant W as "Session Worker (pi)"

  W->>W: "tool_call 命中围栏 -> ApprovalGate 挂起"
  W-->>A: "NDJSON event: approval_requested"
  A->>A: "SessionProcess 登记 pendingApprovals (保持 running 防空闲回收)"
  A-->>S: "WSS event: approval_requested"
  S->>S: "写入 runtime.pendingApprovals + DB approval_events(pending)"
  S-->>B: "SSE /sessions/:id/events -> approval_requested"
  S-->>B: "SSE /api/events -> session_approval (侧边栏亮灯)"

  Note over B,S: "即使此时浏览器刷新/换标签页，重连 snapshot 仍会带回 pendingApprovals[]"

  B->>S: "POST /api/sessions/:id/approvals/:approvalId { decision: allow_once }"
  S->>S: "校验归属与未决存在性"
  S->>A: "WSS frame: approval_response (allowed-once)"
  A->>W: "NDJSON: approval_response"
  W->>W: "resolve Promise -> 放行当次工具执行"
  W-->>A: "NDJSON event: approval_resolved"
  A->>A: "移除 pendingApprovals"
  A-->>S: "WSS event: approval_resolved"
  S->>S: "更新 DB outcome + 清空 runtime.pendingApprovals"
  S-->>B: "SSE 广播 approval_resolved & session_approval(pendingCount=0)"
```

---

## 6. 三包内部模块设计

### 6.1 `agent/` 运行面设计
- **[permission-runtime.ts](../agent/src/session/runtime/permission-runtime.ts)**：
  - **路径围栏 (`checkWorkspaceWritePath`)**：针对 `write`/`edit`，沿父目录回溯至最近已存在祖先执行 `realpathSync` 再拼回未创建子路径，消除符号链接逃逸与前缀撞名漏洞（例如 `/ws/a` 与 `/ws/a-2`），并显式保护 `<cwd>/.pi/extensions`。
  - **并发门控 (`PermissionRuntime`)**：以 `Map<approvalId, PendingApprovalEntry>` 支持单轮并行工具调用同时触发多个审批；`settle()` 幂等清理定时器、`AbortSignal` 监听并保证成对发射 `approval_resolved`。
  - **模型感知 (`renderPermissionPolicyPrompt`)**：通过 pi SDK `before_agent_start` 写入独立的 `systemPromptOptions.sections['permission_policy']`，在切换模式后下一轮立即生效且不影响历史消息前缀缓存。
- **[proc-runtime.ts](../agent/src/session/runtime/proc-runtime.ts)**：
  - `SessionProcRuntime` 持有 `PermissionRuntime` 实例并注入 `DefaultResourceLoader({ noExtensions: true, extensionFactories: [createPermissionExtension(...)] })`，创建后执行 `await session.bindExtensions({ mode: 'rpc' })`。
  - `handleAbort` / `handleShutdown` 在中止 `AgentSession` 前先执行 `permissionRuntime.cancelAll('cancelled')`，确保挂起中的 `tool_call` 立即解阻塞。
- **[process.ts](../agent/src/session/process.ts)**：
  - 维护 `pendingApprovals` 并通过 `summary()` 暴露给 Agent WS `session_snapshot` 与 `/agent/status`，使控制面 Pod 重启重连后能完整恢复正在等待审批的会话。

### 6.2 `server/` 控制面设计
- **单表行聚合（[frame-handler.ts](../server/src/worker/frame-handler.ts) & [manager.ts](../server/src/worker/manager.ts)）**：
  - `WorkerManager.runtimes` 的 `SessionRuntime` 聚合 `ownerUserId`、`ring`、`appliedModel`、`appliedPermission`、`pendingApprovals`，杜绝分散平行 Map 导致的清理遗漏。
  - `syncPermissionIfNeeded` 与 `syncModelIfNeeded` 对称：仅在 `ensured.reused === true` 且 `(epoch, cacheKey)` 漂移时在 `prompt` 前同步 `set_permission`。
- **领域服务与校验（[sessions.service.ts](../server/src/domain/sessions.service.ts) & [sessions.routes.ts](../server/src/http/routes/sessions.routes.ts)）**：
  - TypeBox 严格校验 `PermissionPreset` 与 `ApprovalDecision` 枚举；
  - `updatePermission` 强制检查资源归属、未归档、非运行态（`running`/`starting` 返回 409）；
  - `respondApproval` 校验归属与未决存在性（防重复点击或过期请求，返回 409）。

### 6.3 `web/` 展示面设计
严格遵守 `views/ → composables/ → stores/ → api/` 单向分层：
- **Store 行聚合**：
  - [types.ts](../web/src/stores/session/types.ts) 在 `SessionRuntime` 中新增 `pendingApprovals` 与 `resolvingApprovalIds`；
  - [catalogStore.ts](../web/src/stores/session/catalog/catalogStore.ts) 维护 `draftPermissionPreset`（经 `localStorage` 记忆用户偏好）及 `updateSessionPermission`；
  - [chatStore.ts](../web/src/stores/session/chat/chatStore.ts) 提供 `syncPendingApprovals`、`addPendingApproval`、`resolvePendingApproval`、`clearPendingApprovals` 与带防重入锁和 409 自愈的 `respondApproval`。
- **双通道实时流**：
  - [useSessionEvents.ts](../web/src/composables/realtime/useSessionEvents.ts) / [useUserEvents.ts](../web/src/composables/realtime/useUserEvents.ts) 全部采用 `es.addEventListener` 监听新事件；
  - [bindRealtimeHandlers.ts](../web/src/composables/realtime/bindRealtimeHandlers.ts) 在 `handleSnapshot` 同步权威 `permission` 与 `pendingApprovals`，在 `handleDone` / 非运行 `handleStatus` 清理挂起卡片，在 `handleUserSessionApproval` 仅更新侧边栏计数且不碰游标。
- **UI 组件**：
  - [PermissionSelector.vue](../web/src/views/chatView/components/PermissionSelector.vue)：内嵌于 [ChatComposer.vue](../web/src/views/chatView/components/ChatComposer.vue) 与 [NewSessionPanel.vue](../web/src/views/chatView/components/NewSessionPanel.vue) 的 `#toolbar-left`，紧邻 `ModelSelector.vue`，对 `danger-full-access` 给出琥珀警示色。
  - [ApprovalPromptCard.vue](../web/src/views/chatView/components/ApprovalPromptCard.vue)：锚定在 `QueuedMessagesCard` 上方，支持多条并行审批排队展示（工具标签、提权目标标签、拦截原因、等宽参数/命令预览、「拒绝」与「仅本次允许」按钮）。
  - [SidebarPanel.vue](../web/src/views/chatView/components/SidebarPanel.vue)：当后台会话 `pendingApprovalCount > 0` 时，优先于普通运行动画展示琥珀色脉动圆点及悬停计数提示。

---

## 7. 后续演进架构（Phase 2 & Phase 3）

### 7.1 Phase 2：OS 级进程沙箱与按次提权协议
1. **Linux `bwrap` 包装 pi `bash` 执行器**：
   - 利用 pi SDK 的 `createBashToolDefinition(cwd, { operations })` 注入自定义 `BashOperations`；
   - `read-only`：`bwrap --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --tmpfs <user>/agent --tmpfs <user>/sessions --chdir <cwd> -- bash -c <cmd>`；
   - `workspace-write`：在只读根之上追加 `--bind <cwd> <cwd>`，彻底阻断 `bash` 读写同用户的 `agent/auth.json`、`sessions/*.jsonl` 与其他 workspace；
   - **Fail-Closed**：生产模式启动自检 `bwrap` 可用性；运行时不可用返回 `SANDBOX_UNAVAILABLE`，绝不回退裸跑。
2. **模型按次提权（Escalation）闭环**：
   - 为自定义 `bash`/`write`/`edit` 工具参数扩展成对可选字段：`sandbox_permissions?: 'workspace-write' | 'danger-full-access'` 与 `justification?: string`；
   - 仅当目标模式严格宽于当前模式（`WIDER_MODES`）且 `justification` 非空时触发审批，审批通过后当次以目标模式执行，执行完自动恢复原模式。
3. **企业治理与审计查询**：
   - 在全局 `settings` / 角色策略上增加“最高允许权限上限（Permission Ceiling）”，支持管理员全局禁用或限角色开放 `danger-full-access`；
   - 开放管理后台基于 `approval_events` 的按用户/会话/结果审计检索接口。

### 7.2 Phase 3：MCP 权限细分与实验性 Auto-Review
1. **MCP 细粒度策略**：小荔接入三层 MCP 后，直接复用现有 `createPermissionExtension` 中预留的 `ToolAnnotations` 判定逻辑（`readOnlyHint` / `destructiveHint` / `openWorldHint`），支持按 MCP Server 级别配置默认信任策略。
2. **实验性 `auto` 审查模式**：参考 dsh `dsh-experimental-auto-review`，在 `PermissionRuntime` 与 `ApprovalGate` 之间插入可选的审查层，调用平台 `models` 表中配置的轻量辅助模型对高危工具调用输出结构化 `{ risk: 'low' | 'medium' | 'high', decision: 'allow' | 'deny', reason? }`：`low + allow` 自动放行，其余在 `ask` 策略下回退给现有 `ApprovalPromptCard` 人工确认。

---

## 8. 关键边界与运维检查清单

| 风险场景 | 架构防线 |
|---|---|
| **控制面 K3s Pod 滚动重启** | Worker 进程与挂起审批不中断；控制面重连 Agent 后通过 `session_snapshot.summary.pending_approvals` 恢复 `SessionRuntime.pendingApprovals`，前端无缝继续审批。 |
| **Worker 崩溃或 Agent 失联 ≥ 30s** | `UpstreamFrameHandler` 在 `worker_exited` / `handleAgentOffline` 中立即清空内存挂起表、批量将 DB `pending` 审计置为 `cancelled`，并推 `session_approval(pendingCount=0)` 清除侧边栏红点。 |
| **用户多标签页并发点击审批** | 第一个请求成功下发 `approval_response`；第二个请求命中 409，前端捕获 409 后直接清理本地卡片；同时 `approval_resolved` 广播保证所有标签页最终一致。 |
| **审批挂起期间触发 15 分钟空闲回收** | `SessionProcess.applyEventState` 收到 `approval_requested` 保持 `running` 态，免疫 `isIdleExpired`；由 `ApprovalGate` 自身的 10 分钟超时兜底释放资源。 |
| **用户点击“停止生成”卡死** | `SessionProcRuntime.handleAbort` 先取消全部挂起审批再调用 `session.abort()`，保证 `tool_call` Promise 立即退出。 |
| **数据库迁移遗漏** | 新增迁移必须在 [migrator.ts](../server/src/store/migrator.ts) 静态注册，并通过 `npm --prefix server run migrate` 执行。 |
