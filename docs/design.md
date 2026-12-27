# 小荔（Xiaoli）设计方案

状态：草案，待评审
日期：2026-11-30
产品名：小荔（Xiaoli），内部工具
部署形态：控制面在 K3s，worker 在独立服务器
仓库位置：`C:\\project\\xiaoli`（三包：server / agent / web）
底座：`@earendil-works/pi-coding-agent`（pi SDK）

## 1. 目标与非目标

### 1.1 目标

做一个公司内部、多用户的 agent 平台「小荔」：

- 浏览器聊天，流式输出，工具调用可见、可停止、可追问。
- 每个用户一个服务器上的专属工作目录，用户之间互相不可见。
- 用户自建 workspace，在 workspace 里新建、恢复、归档会话。
- 支持 MCP：公司级、用户级、workspace 级三种来源。
- 支持 skills：公司共享、用户级、workspace 级三种来源。
- 文件浏览与下载；管理员可管用户、配额、审计。
- 控制面部署在公司 K3s 集群，worker 部署在独立服务器，可备份、可升级，先服务几十到一两百人的内部团队。

### 1.2 非目标

首版明确不做：

- 控制面高可用。K3s 侧副本数保持 1，MySQL 单实例和 worker 本地文件系统决定了控制面是有状态单点。
- worker 集群的多节点调度。首版固定一台 worker 服务器（见 D14）。
- 团队共享 workspace、会话分享、访客链接。
- 浏览器里的终端。agent 自己有 bash，但不向用户暴露任意命令执行入口。
- 公网注册、邮件找回密码、自助建号。
- 完整的 MCP OAuth 远程回调（见 §11.4，这是已知限制）。
- 对恶意内核级代码的强隔离。OS 用户隔离防的是用户之间误读，不是防内核提权。
- 管理后台查看用户会话正文。管理员默认只看审计和用量，不看内容。

## 2. 关键决策

| #   | 决策                                                                            | 理由                                                                                                                       |
|-----|---------------------------------------------------------------------------------|----------------------------------------------------------------------------------------------------------------------------|
| D1  | 新建 `xiaoli` 仓库（server / agent / web 三包），直接用 pi SDK，不基于 p2/p3 改 | p2 是单 owner 原型且将废弃；p3 是“一人一实例”，多用户只有草图。SDK 直接提供 skills、MCP、会话、compaction、工具循环。      |
| D2  | 每个活跃会话一个 worker 进程                                                    | 崩溃隔离、MCP 进程隔离、状态简单；空闲可回收。                                                                             |
| D3  | 每用户一个独立 Unix 账号，worker 以该账号运行                                   | API 权限管不住 agent 的 bash；只有 OS 权限能阻止 A 读 B 的目录。                                                           |
| D4  | MySQL 8 + worker 服务器本地文件系统                                             | 内部规模够用；元数据进 MySQL，正文留在 pi 的 JSONL；后续可换托管 MySQL/主从。                                              |
| D5  | 账号密码登录，管理员建号                                                        | 用户已确认；不引入 IdP 依赖。表结构预留身份提供商，后续可加 OIDC/SSO。                                                     |
| D6  | workspace 默认私有                                                              | 符合“每人一个专属目录”；共享是后续能力，不提前做。                                                                         |
| D7  | 会话正文用 pi 的 JSONL，DB 只存索引                                             | 不复制两份；pi 的恢复、分支、compaction 直接可用。                                                                         |
| D8  | MCP 和 skills 都做三层，MCP 密钥不落用户目录                                    | 公司资源可统一管理；用户和 workspace 可覆盖；运行时只把密钥放进该会话 worker 的内存。                                      |
| D9  | 文件浏览首版只读                                                                | 降低写路径、审计和冲突的复杂度；agent 仍然是唯一写入者。                                                                   |
| D10 | 控制面可信，用户之间不可信                                                      | 服务端进程能读所有用户文件，这是运维和备份需要的；隔离边界是用户与用户之间，不是用户与服务端之间。                         |
| D11 | 前端用 Vue 3 + Vite                                                             | 团队选型；Composition API + SFC 适合聊天/面板这类组件化 UI，Vite 提供 HMR 和标准构建。                                     |
| D12 | HTTP 层用 Fastify 5                                                             | 控制面是 REST + SSE，Fastify 自带 schema 校验、hook、日志、静态资源、限流和测试注入；比 NestJS 轻，比裸 `node:http` 省事。 |
| D13 | MySQL 访问用 Kysely + mysql2                                                    | Kysely 保留 SQL 形态和类型安全，迁移可控；mysql2 是成熟的 MySQL 驱动。不引入 Prisma 这类重型 ORM。                         |
| D14 | 控制面与 worker 分机部署：控制面在 K3s，worker 在独立服务器                     | 覆盖 D2/D3/D4 的运行位置，四个决策本身不变。控制面可随集群发布和回滚；worker 保留宿主 OS 账号隔离，不引入容器逃逸面。      |
| D15 | worker 与控制面之间用显式 WSS 会话协议，不使用进程管道                          | 分机后 stdin/stdout 已不可用；协议语义（init/prompt/abort/event/result）不变，只换传输层，并补上鉴权、心跳和重连。         |
| D16 | 用户数据常驻 worker 服务器，控制面不保存正文                                    | 每个用户一个 Unix 账号的前提是 UID 与文件属主在同一台机器；控制面读文件通过 worker 的只读文件流，而不是直接挂载磁盘。      |

## 3. 总体架构

```text
Browser
  │ HTTPS, SSE
  ▼
Ingress（K3s 内置 Traefik，或 Caddy / Nginx）
  ▼
K3s：Control Plane Pod（Fastify 5 / Node 进程，副本数 1）
  ├─ Web 静态资源（web/dist，同镜像）
  ├─ 登录、用户、角色、配额
  ├─ Workspace / Session / File API
  ├─ MCP / Skills 管理
  ├─ 审计、用量
  ├─ MySQL（元数据；托管实例或同集群 StatefulSet）
  └─ Worker Manager（WS 客户端）
        │ WSS：JSON 帧，mtls 或 token 鉴权
        │ 控制面 → worker 服务器，独立网段
        ▼
Worker 服务器（systemd 管理）
  Worker Agent（以系统用户 xiaoli 运行）
        │ sudo -n -u xiaoli-u-xxxx /opt/xiaoli/bin/run-worker
        ▼
  Session Worker 进程（系统用户 xiaoli-u-xxxx）
        ├─ pi AgentSession
        ├─ MCP stdio / HTTP 客户端
        ├─ skills 加载
        └─ 会话 JSONL（用户目录内）
```

两级进程：控制面 Pod 里的 Worker Manager 只负责协议和调度，真正启动会话进程的是 worker 服务器上的 Worker Agent。`sudo`
切用户只发生在 worker 服务器内部，控制面完全没有 root 能力。

请求路径：

```text
POST /api/sessions/:id/messages
  → 控制面鉴权、配额、路径检查
  → Worker Manager 经 WSS 找到或启动该会话的 worker
  → worker 调 pi 的 session.prompt()
  → pi 事件经 worker 归一化，经 WSS 回到控制面
  → 控制面分配 seq，写入 SSE 环形缓冲
  → 浏览器 EventSource 收到增量
  → 结束后控制面更新会话状态和用量
```

控制面不执行模型请求，也不执行工具。它只做鉴权、编排、持久化索引、转发事件。这样 worker 崩溃不会带走整个服务。

### 3.1 技术栈

| 层       | 选型                                           | 用途                                                      |
|----------|------------------------------------------------|-----------------------------------------------------------|
| 运行时   | Node.js 22.19+（推荐 24 LTS）                  | 控制面、worker、构建脚本                                  |
| 语言     | TypeScript                                     | 全栈类型约束                                              |
| HTTP     | **Fastify 5**                                  | 路由、hook、SSE、静态资源、限流                           |
| 请求校验 | **TypeBox + `@fastify/type-provider-typebox`** | 请求/响应 schema，Fastify 统一 400                        |
| 数据库   | **MySQL 8.0+（InnoDB / utf8mb4）**             | 用户、workspace、session 索引、配额、审计                 |
| DB 访问  | **Kysely + `mysql2`**                          | 类型安全查询、事务、迁移；不引入 Prisma                   |
| 认证     | `@fastify/cookie` + Node `crypto.scrypt`       | 登录会话、CSRF                                            |
| 上传     | `@fastify/multipart`                           | skill 包/附件上传，大小限制                               |
| 安全头   | `@fastify/helmet` + `@fastify/rate-limit`      | CSP/HSTS、登录和 API 限流                                 |
| 日志     | Fastify 内置 Pino                              | 结构化日志，脱敏                                          |
| Agent    | `@earendil-works/pi-coding-agent`              | agent 循环、工具、会话、skills、MCP                       |
| 前端     | Vue 3 + Vite + Vue Router                      | 聊天、workspace、管理后台；构建成静态资源，与控制面同镜像 |
| 测试     | Node `node:test` / Vitest + `fastify.inject()` | 后端集成测试、前端组件测试                                |
| 隔离     | Unix 账号 + `sudo` + systemd                   | 每用户独立系统账号，只在 worker 服务器上                  |
| 部署     | K3s（控制面）+ Linux + systemd（worker）       | 控制面进集群；worker 保留宿主账号，不进容器               |

### 3.2 为什么不用 NestJS

- 控制面主要是 REST + SSE，没有复杂的模块/依赖注入需求。
- Fastify 的 schema、hook、日志、静态资源、限流和 `inject()` 测试已经够用。
- NestJS 的装饰器、模块和 DI 会增加学习成本；如果公司标准就是 NestJS，可以换，但设计里的路由/服务边界不变。
- 同理，不引入 Prisma：MySQL 的 schema 和查询直接可控，Kysely 更接近 SQL。

## 4. 身份、登录与权限

### 4.1 账号模型

- 管理员建号，不开放自助注册。
- 角色只有两种：`admin`、`member`。
- 每个用户都有：
    - 应用层 `user_id`（Snowflake，时间有序）。
    - 系统账号 `os_user`，形如 `xiaoli-u-7f3a1c2e`。
    - 专属根目录 `/srv/xiaoli/users/<user_id>/`。
- 用户首次登录必须改密码。
- 管理员可以重置密码、禁用用户、调整配额。
- 禁用用户时：撤销所有登录会话、停止其所有 worker、保留数据一段时间（默认 30 天），之后由管理员删除。

### 4.2 密码

- 使用 Node 内置 `crypto.scrypt`，不引入原生依赖。
- 每个密码独立随机 salt；参数至少 `N=32768, r=8, p=1`，并设置足够的 `maxmem`。
- 存储格式包含算法版本、参数、salt、hash，便于以后升级到 Argon2id。
- 密码策略：至少 12 位；不强制复杂字符组合；拒绝常见弱密码表。
- 登录限流：按 IP 和账号双维度，例如 5 次/分钟、20 次/小时；连续失败锁定 15 分钟。
- 首版不做 TOTP；如果公司安全要求高，第二阶段加 TOTP，成本不高。

### 4.3 登录会话

- 登录成功后生成 32 字节随机 token，数据库只存 SHA-256。
- Cookie：`xiaoli_session`，`HttpOnly`、`Secure`、`SameSite=Lax`、`Path=/`。
- 有效期：空闲 12 小时，绝对 7 天；每次请求滑动续期。
- 数据库存 `csrf_token`，登录后通过 `GET /api/me` 返回；所有写请求必须带 `X-CSRF-Token`。
- 所有写请求额外校验 `Origin`/`Host`，防止跨站请求。
- 退出登录撤销当前会话；修改密码撤销除当前外的其他会话；管理员禁用用户撤销全部会话。

### 4.4 授权

所有用户资源都带 `owner_user_id`。路由分两类：

```text
普通资源路由：当前用户 == 资源 owner，否则 403
管理路由：    当前用户 role == admin，且只返回元数据/用量/审计
```

admin 不通过普通资源路由读别人的会话和文件；即使 admin 也不行。这样管理员账号被盗时，不能直接批量导出别人的工作内容。需要排障时走服务器文件系统，属于运维权限，不放进
Web 后台。

### 4.5 未来的 SSO

保留 `user_identities(user_id, issuer, subject)` 表。密码登录写 `issuer = "local"`。以后接 OIDC 时：

- 新增 `issuer = <公司 IdP>` 的身份。
- 首次登录按邮箱或管理员绑定到已有用户。
- 密码登录可以保留为应急入口，或按公司策略关闭。

## 5. 隔离模型

这是整个方案的安全核心。分机部署后，隔离模型的所有规则都只作用于 **worker 服务器**；控制面所在的 K3s
集群里没有用户数据、没有用户账号，也不需要接受任何来自 worker 主机上用户的输入。

### 5.1 账户与组

```text
系统用户：xiaoli          运行控制面，不登录
系统组：  xiaoli          控制面成员；所有用户目录的组
系统组：  xiaoli-workers  所有 xiaoli-u-* 账号
系统用户：xiaoli-u-7f3a1c2e  某个用户的 agent 身份，shell 为 nologin
```

约束：

- `xiaoli` 在 `xiaoli` 组。
- `xiaoli-u-*` 不在 `xiaoli` 组。
- 每个 `xiaoli-u-*` 有独立的主组 `xiaoli-u-x`；`xiaoli-workers` 只作为附加组用于 sudo 目标匹配，不作为文件组。否则同一附加组会把文件权限放大到其他用户。
- 用户目录归 `xiaoli-u-*:xiaoli`，目录权限 0750 或 0770。
- 用户新建文件通过 umask `0007` 得到 0660/0770，保证控制面可读，其他用户不可读。
- 不要给 `xiaoli-u-*` 任何 supplementary group 包含 `xiaoli`。

### 5.2 目录权限

```text
/srv/xiaoli/           0755  xiaoli:xiaoli
  data/                0700  xiaoli:xiaoli
  users/               0755  xiaoli:xiaoli
  users/<user_id>/     0750  xiaoli-u-x:xiaoli
    agent/             0770  xiaoli-u-x:xiaoli
    sessions/          0770  xiaoli-u-x:xiaoli
    workspaces/        0770  xiaoli-u-x:xiaoli（setgid）
      <workspace_id>/  0770  xiaoli-u-x:xiaoli（setgid）
    logs/              0750  xiaoli-u-x:xiaoli
    trash/             0770  xiaoli-u-x:xiaoli
```

公司共享资源需要所有用户可读：

```text
/srv/xiaoli/shared/        0755  xiaoli:xiaoli
  skills/                  0755  xiaoli:xiaoli
  templates/               0755  xiaoli:xiaoli
```

效果：

- `xiaoli-u-a` 读不了 `xiaoli-u-b` 的目录。
- `xiaoli` 可以读所有目录，用于备份、文件浏览、索引。
- 用户自己的 agent 可以读写自己的 workspace。
- 用户不能通过 API 或 bash 跨到别人的目录。

### 5.3 Worker 启动方式

分机后，启动链变成两级：**控制面（K3s）→ Worker Agent（worker 服务器）→ 会话进程（用户账号）**。控制面本身没有任何 root
能力，也不在有用户数据的机器上。

```text
Control Plane Pod（K3s）
   │ WSS + 鉴权（控制面 → worker 服务器）
   ▼
Worker Agent（worker 服务器，systemd，系统用户 xiaoli）
   │ 校验请求：user_id → os_user、路径白名单、并发与配额
   │ sudo -n -u xiaoli-u-xxxx /opt/xiaoli/bin/run-worker session <id>
   ▼
Session Worker 进程（系统用户 xiaoli-u-xxxx）
```

Worker Agent 以 `xiaoli` 运行，不能直接 `setuid`，所以仍然通过受控的 sudo 规则启动会话进程：

```text
xiaoli ALL=(%xiaoli-workers) NOPASSWD: /opt/xiaoli/bin/run-worker
```

`run-worker` 是 root 所有、不可被 `xiaoli` 或用户修改的包装脚本：

- 只接受 `session <会话ID>` 或 `setup <任务ID>` 两种参数形式，并做格式校验。
- 拒绝以 root 或非 `xiaoli-u-*` 身份运行。
- 清空环境变量，重新设置 `HOME`、`USER`、`PATH`、`TMPDIR`、`PI_CODING_AGENT_DIR`。
- 设置 `umask 0007`，保证新建文件/目录对 `xiaoli` 组可读写，对其他用户不可读。
- `exec` 到固定路径的 Node 和固定的 worker 入口。
- init 配置仍经 stdin 下发：Agent `exec` 时接管该会话进程的 stdin/stdout，这条管道只属于这一个会话（见 §8.3.2）。

创建系统账号、创建 workspace 目录、删除用户需要 root，另有一个受控 helper：

```text
xiaoli ALL=(root) NOPASSWD: /opt/xiaoli/bin/provision
```

`provision` 从 JSON 读指令，只接受固定操作：`create-user`、`ensure-workspace`、`remove-user`、`chown-tree`。它校验用户名模式、UID
范围、路径必须落在 `/srv/xiaoli/users/` 下，绝不接受任意命令字符串。这个 helper 属于可信计算基：Worker Agent
被攻破时可以调用它，但只能做上述有限操作。

关键变化：`provision` 现在只能由 **worker 服务器本机** 调用。控制面要建用户或建 workspace 时，走 Worker Agent 的 API（
`provision` 指令），不再直接 ssh 或 sudo 到宿主机。

开发环境提供 `XIAOLI_WORKER_MODE=direct`，控制面与 Worker Agent 同机运行、以当前用户直接启动，不需要 sudo 和 WSS。生产环境必须是
`wss` + `sudo` 模式，启动时做自检。

### 5.4 这个隔离不解决什么

- 不防内核漏洞或容器逃逸。
- 不防 Worker Agent 被攻破；它本来就能读该服务器上所有用户的目录，也能调用 `provision`。
- 不防用户把自己的模型密钥或 MCP 密钥交给 agent；密钥对该用户的 agent 进程可见。
- 不防用户之间通过公司网络服务互相攻击。
- 不提供网络出口控制；如果公司要求禁止 agent 访问外网，需要在 worker 服务器上加代理/防火墙策略。
- 不防 Worker Agent 的 WSS 端点被冒用；这条由 §8.6 的鉴权补上，但它只是第二道门，第一道仍是 OS 账号。

需要更强隔离时，后续可以把 worker 换成 per-user 容器或 nsjail/bubblewrap，但 Worker Agent 协议不变。

## 6. 数据模型

MySQL 8.0+，InnoDB，`utf8mb4_0900_ai_ci`，连接隔离级别 `READ COMMITTED`，`sql_mode` 开启严格模式。所有时间存 UTC 的
`DATETIME(3)`；应用层做时区转换。迁移用 Kysely 的迁移表（默认 `kysely_migration`），只向前。

### 6.1 表

| 表                 | 关键字段                                                                                                                                                                         | 说明                                                                |
|--------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|---------------------------------------------------------------------|
| `users`            | `id`, `username`, `display_name`, `role`, `password_hash`, `must_change_password`, `os_user`, `uid`, `gid`, `disabled`, `created_at`, `last_login_at`                            | 应用用户与系统账号映射                                              |
| `user_identities`  | `user_id`, `issuer`, `subject`                                                                                                                                                   | 密码登录为 `local`；为 SSO 预留                                     |
| `auth_sessions`    | `id`, `user_id`, `token_hash`, `csrf_token`, `created_at`, `last_seen_at`, `expires_at`, `revoked_at`, `ip`, `user_agent`                                                        | 浏览器登录会话                                                      |
| `workspaces`       | `id`, `user_id`, `name`, `slug`, `path`, `description`, `default_model`, `default_thinking`, `settings_json`, `status`, `created_at`, `updated_at`, `archived_at`, `deleted_at`  | 用户自建工作区；`settings_json` 存 skills/MCP 绑定和工具禁用列表    |
| `sessions`         | `id`, `user_id`, `workspace_id`, `title`, `pi_session_id`, `session_file`, `status`, `model`, `thinking`, `last_run_at`, `last_error`, `created_at`, `updated_at`, `archived_at` | 会话索引；正文在 JSONL                                              |
| `message_receipts` | `id`, `session_id`, `client_message_id`, `created_at`                                                                                                                            | 消息幂等：同一会话的同一客户端消息 ID 只处理一次                    |
| `mcp_servers`      | `id`, `scope`, `owner_user_id`, `workspace_id`, `name`, `transport`, `config_json`, `secrets_enc`, `enabled`, `exposure`, `created_by`, `created_at`, `updated_at`               | 三层 MCP 配置                                                       |
| `skills`           | `id`, `scope`, `owner_user_id`, `workspace_id`, `name`, `description`, `source_path`, `source_kind`, `enabled`, `installed_by`, `created_at`                                     | 三层 skills 元数据                                                  |
| `workspace_skills` | `workspace_id`, `skill_id`, `enabled`                                                                                                                                            | 公司/用户 skill 在某个 workspace 的开关                             |
| `usage_events`     | `id`, `user_id`, `session_id`, `model`, `input_tokens`, `output_tokens`, `cache_read`, `cache_write`, `cost_usd`, `created_at`                                                   | 每轮用量                                                            |
| `quotas`           | `user_id`, `monthly_token_limit`, `monthly_cost_limit`, `max_concurrent_runs`, `max_workspaces`, `max_storage_bytes`                                                             | 用户配额，管理员可覆盖                                              |
| `worker_servers`   | `id`, `endpoint`, `status`, `last_heartbeat_at`, `capacity_json`, `os_version`, `pi_version`, `created_at`                                                                       | worker 服务器注册表；首版一台，多台时按容量分配                     |
| `worker_sessions`  | `session_id`, `worker_server_id`, `pid`, `state`, `started_at`, `last_seen_at`, `lease_expires_at`                                                                               | 会话进程在哪台机器、pid、状态；租约到期由控制面判定为 `interrupted` |
| `audit_events`     | `id`, `ts`, `actor_user_id`, `action`, `target_type`, `target_id`, `metadata_json`, `ip`                                                                                         | 只记控制面动作，不记消息正文                                        |
| `settings`         | `key`, `value_json`, `updated_at`                                                                                                                                                | 全局设置，如默认模型、允许的工具                                    |

### 6.2 会话正文

- 每个会话一个 pi JSONL 文件：`<user>/sessions/<workspace_id>/<session_id>.jsonl`，**在 worker 服务器本地磁盘**，不在控制面、也不在
  K8s 卷上。
- 控制面只存 `session_file` 索引；读正文一律经 Worker Agent（§13.6）。这一条决定了 worker 服务器必须持久化，也决定了它不能频繁重建。
- 文件由 worker 以用户身份写入；控制面以 `xiaoli` 组权限读写（浏览时只读，归档/删除时移动文件）。
- DB 的 `session_file` 是权威路径；`pi_session_id` 用于和 pi 内部 ID 对齐。
- 服务端重启后，列表来自 DB；打开会话时按 `session_file` 恢复，不重新扫描整个目录。
- 删除会话：先停止 worker，DB 标记删除，文件移到 trash，定时清理。

### 6.3 状态

会话状态：

```text
idle → starting → running → idle
                  ├→ failed
                  └→ interrupted（服务端重启/worker 崩溃）
```

`running` 不是持久事实，而且分机后它属于 **worker 服务器**，不属于控制面。判定规则：

- 会话进程存活 = `worker_sessions.lease_expires_at` 未过期，由 Worker Agent 每 10 秒心跳续期。
- 控制面 Pod 重启**不动** `running` 状态；重连 Agent 后以 `snapshot` 为准。
- 租约过期（Agent 失联或进程消失）才改成 `interrupted`，并提示用户“上次运行被中断，可以重试”。不要假装它还在跑。

### 6.4 MySQL 约定

- 主键统一 `BIGINT UNSIGNED`（应用生成 Snowflake ID，对外以十进制字符串传输，节点号由 `XIAOLI_NODE_ID` 配置）；token hash 用 `BINARY(32)`；密钥密文用 `VARBINARY`；金额用 `DECIMAL(12,6)`，不要用浮点。
- 时间统一 `DATETIME(3)`，连接 `time_zone='+00:00'`，应用层只处理 UTC。
- 外键默认 `RESTRICT`；用户/workspace 用软删除，不级联删除审计和用量。
- `mcp_servers` 和 `skills` 的 scope 唯一性：MySQL 唯一索引允许多个 NULL，因此增加生成列
  `owner_key = COALESCE(owner_user_id, '')` 和 `workspace_key = COALESCE(workspace_id, '')`，唯一索引建在
  `(scope, owner_key, workspace_key, name)` 上。
- JSON 列只存数据，不做 schema 约束；写入前在应用层用 TypeBox 校验，读取后也要按版本兼容。
- 配额检查放在事务里：对 `quotas` 行 `SELECT ... FOR UPDATE`，然后写 `usage_events`；消息幂等用
  `message_receipts(session_id, client_message_id)` 唯一索引。
- 常用索引：`sessions(workspace_id, updated_at)`、`sessions(user_id, status)`、`usage_events(user_id, created_at)`、
  `audit_events(ts)`、`auth_sessions(token_hash)`。
- `username` 存小写，唯一索引；显示名单独存，允许中文。
- 连接池用 `mysql2`，默认 10–20 个连接；`waitForConnections`、`queueLimit`、`timezone: "Z"`。不要每个请求新建连接。
- **worker 不直接访问 MySQL**。只有控制面读写 DB；worker 通过 stdio 协议拿配置、回事件。
- 迁移在 CI 里跑一遍空库；集成测试用独立 schema，不共享开发库。

## 7. 文件系统布局

下面这棵树**整体位于 worker 服务器**。控制面的容器里没有用户目录、也没有 `master.key`：容器是临时的，用 K8s Secret
挂载配置即可，不应持有用户数据。

```text
Worker 服务器：/srv/xiaoli/
  data/
    master.key                 # 0600 xiaoli，加密 MCP 密钥用
  users/
    <user_id>/
      agent/                   # pi 的 agentDir
        settings.json
        auth.json              # 模型密钥，0640
        models.json
        skills/
        mcp-auth.json          # 如果使用 pi 的 MCP OAuth 存储
      sessions/
        <workspace_id>/
          <session_id>.jsonl
      workspaces/
        <workspace_id>/         # pi 的 cwd
          .pi/
            skills/
            prompts/
            settings.json
          ... 用户文件
      logs/
        worker-<session_id>.log
      trash/
  shared/
    skills/                    # 公司共享 skills，只读
    templates/                 # workspace 模板
  run/
  backups/
```

约定：

- workspace 目录名用不可变的 `<workspace_id>`，展示名可改。改名不移动目录，避免会话和相对路径失效。
- 用户根目录是“专属工作目录”，workspace 是它下面的子目录。
- `agent/` 和 `sessions/` 不进 workspace，agent 的文件工具默认只看到 workspace（但 bash 仍能访问自己的整个用户目录，这是有意保留的）。
- 公司共享 skills 不复制到用户目录；worker 通过 `additionalSkillPaths` 加载，按权限只读。
- 共享 skills 和模板由管理后台维护，下沉到 worker 服务器的 `shared/` 由 Worker Agent 写入；控制面不直接写这个目录。

```text
K3s 集群：
  Secret  xiaoli-secrets        DATABASE_URL、master.key、join token
  ConfigMap xiaoli-config       非敏感配置
  Job     xiaoli-migrate        发布前跑 Kysely 迁移，失败则阻止 rollout
```

`master.key` 同时存在两处会带来一致性问题：控制面用它加密 MCP 密钥（§11.2），而 worker 服务器需要它解密吗？不需要：控制面解密后经
WSS 下发。所以 `master.key` 只放在 K8s Secret 一处，worker 服务器的 `data/` 目录首版可以留空，仅用于将来本地缓存。

## 8. 会话与 Worker

### 8.1 为什么一个会话一个进程

- 一个会话卡死、MCP 崩溃、OOM，不影响其他会话。
- 每个进程只持有一个 `AgentSession`，状态简单，恢复路径短。
- 可以按会话做资源上限和空闲回收。
- 代价是进程内存开销；用空闲回收和全局 worker 上限控制。

Worker Manager 的可配置项：全局 worker 上限、每用户同时运行数（默认 2）、空闲回收时间（默认 15 分钟）、单 worker 最长生命周期（默认
12 小时，下一次消息时重建）。同一会话的多个浏览器标签页共享同一个 worker，事件广播给所有连接；任一标签页都可以发消息和停止，先到先得。

分机后这些上限由 **Worker Agent** 执行，而不是控制面：Agent 是本机唯一知道真实进程数与内存的地方。控制面只做用户侧的排队和提示。

### 8.2 生命周期

```text
首次发消息
  → 控制面创建/读取会话记录
  → Worker Manager 经 WSS 请求 Worker Agent 启动该会话
  → Worker Agent 检查并发上限、确认 user_id → os_user、路径在用户根目录内
  → Worker Agent 执行 sudo -u <os_user> run-worker session <session_id>
  → worker 收到 init
  → worker 打开或创建 SessionManager
  → worker 创建 AgentSession、加载 skills/MCP
  → worker 回 ready
  → 控制面发送 prompt
  → 事件流回控制面
  → agent_settled 后 worker 保持 idle

空闲 15 分钟
  → 控制面发 shutdown（经 Worker Agent）
  → worker 关闭 MCP、flush 会话文件、退出
  → 下次消息重新启动并恢复
```

两处重启要分开处理，这是分机后最容易出问题的地方：

**控制面 Pod 重启**（滚动发布、扩缩容、崩溃）：

- Session worker **不随之退出**。worker 的存活由 Worker Agent 决定，不由控制面进程决定。
- 控制面重启后重新连上 Worker Agent，按 `session_id` 重新订阅事件；正在运行的会话从 SSE 环形缓冲补发。
- DB 中 `running` 的会话**不改**为 `interrupted`，因为运行状态由 `worker_sessions` 表（§6.1）的租约表示，而租约属于 Worker
  Agent，不属于控制面 Pod。
- 代价：控制面重启期间产生的 SSE 增量会丢失订阅者，前端靠 `Last-Event-ID` 或 `snapshot` 恢复。

**Worker Agent 或 worker 服务器重启**：

- Agent 启动时不应假设任何会话还在；它先扫描本机残留的会话进程并清理，再重建租约表。
- 控制面侧：连续 3 次心跳失败后，把该服务器上的会话标为 `interrupted`，并提示用户“上次运行被中断，可以重试”。
- 下一次打开会话时按 `session_file` 恢复；JSONL 在 worker 服务器本地，不依赖控制面。

worker 崩溃：

- Worker Agent 拿到退出码，经 WSS 上报 `worker_exited`；控制面把本次运行标记失败，不自动重放已发送的 prompt，避免重复执行工具副作用。
- 下次按需启动 worker 时，从 JSONL 恢复；连续启动失败 3 次则把会话标为 `failed`，需要用户手动重试。
- 崩溃前已提交到 JSONL 的消息保留。

### 8.3 Worker 协议

协议分两层，帧语义一致、传输不同。

### 8.3.1 控制面 ↔ Worker Agent（WSS）

**传输：WSS**，一条长连接承载多个会话。帧是 JSON，单帧上限 1 MiB；二进制大块（文件预览、附件）走同一个连接的分块帧，不另开连接。

| 方向           | 帧                                                                                 | 作用                                                                                              |
|----------------|------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------------|
| 控制面 → Agent | `ensure_session`                                                                   | 会话 ID、用户 ID、workspace ID、模型配置、MCP 配置、skills 开关、工具禁用列表、公司 system prompt |
| 控制面 → Agent | `prompt` / `abort` / `set_model` / `set_thinking` / `compact` / `shutdown_session` | 带 `session_id`，原样转发给会话进程，Agent 不解释内容                                             |
| 控制面 → Agent | `provision`                                                                        | 建用户、建 workspace 目录、删用户等 root 操作，转调 `provision` helper                            |
| 控制面 → Agent | `file_read` / `file_list`                                                          | 文件面板的只读访问，Agent 按路径白名单执行                                                        |
| Agent → 控制面 | `snapshot`                                                                         | 连接建立或重连时的全量状态：有哪些会话进程、各自状态、磁盘和内存占用                              |
| Agent → 控制面 | `event` / `result` / `log`                                                         | 会话事件、指令响应、诊断日志                                                                      |
| Agent → 控制面 | `worker_exited`                                                                    | 会话进程退出，带退出码和原因                                                                      |
| Agent → 控制面 | `heartbeat`                                                                        | 每 10 秒一次，带负载摘要                                                                          |

### 8.3.2 Worker Agent ↔ 会话进程（本机管道）

- 会话进程的 stdin/stdout 由 Agent `exec` 时直接接管，不经过任何网络，保持原来换行分隔 JSON 的帧格式。
- 好处是：用户数据和密钥**永远不进控制面的进程**，只在 worker 服务器内存里；控制面被攻破也只能看到事件摘要。
- 例外是模型密钥（§14.1）和 MCP 密钥（§11.2）：它们必须由控制面下发，路径是 WSS → Agent 内存 → 会话进程 stdin，不落盘、不进日志。

Agent → 会话进程：

| 消息           | 作用                                                                                                                                      |
|----------------|-------------------------------------------------------------------------------------------------------------------------------------------|
| `init`         | 会话 ID、workspace 路径、agentDir、sessionDir、`sessionFile`（恢复时）、模型配置、MCP 配置、skills 开关、工具禁用列表、公司 system prompt |
| `prompt`       | 文本、图片、`behavior: "new" \| "steer" \| "follow_up"`、客户端消息 ID                                                                    |
| `abort`        | 停止当前运行，等待 idle                                                                                                                   |
| `set_model`    | 切换模型                                                                                                                                  |
| `set_thinking` | 切换思考级别                                                                                                                              |
| `compact`      | 手动压缩上下文                                                                                                                            |
| `shutdown`     | 优雅退出                                                                                                                                  |

会话进程 → Agent：

| 消息     | 作用                                                                    |
|----------|-------------------------------------------------------------------------|
| `ready`  | 初始化完成，带 pid、pi 版本、`sessionFile`、`piSessionId`、模型是否可用 |
| `event`  | 归一化后的运行事件                                                      |
| `result` | 命令的响应，带请求 ID                                                   |
| `log`    | 需要写日志的诊断信息                                                    |

两层帧是同名的：Agent 收到会话进程的 `event`/`result`/`log` 后，原样包上 `session_id` 发成 WSS
帧，字段不变。这样会话进程不需要知道自己跑在哪种部署形态下（分机或 `direct` 开发模式）。

### 8.3.3 重连语义

- Agent 侧维护每个会话的事件序号；控制面断开期间，事件进 Agent 的本地环形缓冲（每会话保留最近 2000 条，约 5 分钟）。
- 重连后控制面发 `subscribe(session_id, from_seq)`，Agent 先补发缓冲内的事件，超出范围就发该会话的 `snapshot`。
- 控制面超过 30 秒收不到 heartbeat 就判定 Agent 不可用，把该服务器上的会话标为 `interrupted`（见 §8.2）。

### 8.3.4 事件集合

事件归一化为固定集合，避免把 pi 的全部内部事件泄露给前端：

```text
status           idle / running / stopping
assistant_delta  文本增量
thinking_delta   思考增量
tool_start       callId、工具名、参数摘要
tool_update      callId、进度或部分输出
tool_end         callId、成功/失败、结果摘要
usage            input/output/cache/cost
title            会话标题变化
queue            待处理的 steer/follow-up
error            可重试或不可重试
done             本次运行结束
```

文本增量在会话进程侧合并到 30–50 ms 一帧，避免每个 token 一次 IPC/SSE。工具参数和结果在发给前端前截断并做密钥脱敏；完整内容留在会话
JSONL 里。

分机后同一段增量要经过三次转发（会话进程 → Agent → WSS → 控制面 SSE），所以合并窗口不能省：不合并时每 token 会产生 3
次跨进程或跨机传输，50 并发会话下带宽和 GC 都会明显变差。

### 8.4 AgentSession 配置

worker 中创建：

```text
cwd            = <user>/workspaces/<workspace_id>
agentDir       = <user>/agent
sessionDir     = <user>/sessions/<workspace_id>
settings       = SettingsManager.create(cwd, agentDir)
modelRuntime   = ModelRuntime.create({ authPath, modelsPath })
sessionManager = 新建：SessionManager.create(cwd, sessionDir)
                 恢复：SessionManager.open(sessionFile, sessionDir, cwd)
resourceLoader = DefaultResourceLoader({
                   cwd, agentDir, settingsManager,
                   additionalSkillPaths: [公司 skills 目录],
                   skillsOverride: 按 DB 开关过滤,
                   extensionFactories: [createMcpExtension({ loadConfig })],
                   appendSystemPrompt: [公司策略文本],
                   noExtensions: true,
                   disabledBuiltinExtensions: ["mcp"],
                 })
session        = createAgentSession({ cwd, agentDir, modelRuntime, sessionManager,
                   settingsManager, resourceLoader, tools: [...platformTools, "mcp__*"],
                   excludeTools })
session.bindExtensions()
```

要点：

- `sessionDir` 不是 `createAgentSession` 的选项；它用于构造 `SessionManager`。新建和恢复都必须用同一个目录。
- `skillsOverride` 让“启用/禁用 skill”成为纯过滤，不需要改磁盘上的 skill 文件。
- `createMcpExtension({ loadConfig })` 让 MCP 配置从控制面传入，不依赖用户目录里的 `mcp.json`，密钥不落盘。
- `appendSystemPrompt` 保证公司策略始终追加；workspace 的 `AGENTS.md`/`SYSTEM.md` 可以补充，但不能移除公司策略。
- workspace 标记为可信（目录属于该用户），让 `.pi/skills` 和 `AGENTS.md` 生效；在创建 loader 前调用
  `settingsManager.setProjectTrusted(true)`。同时 `noExtensions: true` 关掉 `.pi/extensions`，MCP 只由 `loadConfig` 提供，不读
  `.pi/mcp.json`。这样用户不能用 workspace 文件扩展平台能力，但可以写自己的 skill 和项目说明。
- `session.subscribe` 转发事件；`session.prompt` 用 `streamingBehavior` 处理 steer/follow-up；`session.abort` 停止。
- `session.getSessionStats()` 提供用量和 token 统计，用于 `usage_events`。

### 8.5 工具策略

- 默认工具：`read`、`bash`、`edit`、`write`。
- 平台用固定 allowlist：`read`、`bash`、`edit`、`write`，再加 `mcp__*`（MCP 关闭时不加）。这样 workspace 的 `.pi/settings.json`
  不能自行打开平台没允许的工具。
- `excludeTools` 做全局和 workspace 的禁用列表；workspace 只能追加禁用，不能移除全局禁用项。
- 需要限制 MCP 时用 `exposure`/`toolExposure`，不要靠工具名白名单。
- MCP 工具通过 `exposure` 控制：首版只启用 `direct`，让模型直接看到；`deferred`/`codemode` 需要同时加载 pi 的
  `tool_search`/`codemode` 扩展，放到第二阶段。
- 不提供“命令白名单”作为安全边界；bash 的权限就是 OS 用户的权限。真正的边界是 Unix 账号。

### 8.6 Worker Agent

Worker Agent 是 worker 服务器上常驻的进程，职责只有四类：

1. **连接**：与控制面保持一条 WSS。是 Worker Agent 主动连控制面（出站），不是控制面连 Worker Agent。这样 worker
   服务器不需要对集群开任何入站端口。
2. **进程管理**：按 `ensure_session` 启动会话进程、按 `shutdown_session` 回收、按空闲时间和数量上限做淘汰。它持有每个会话的本地环形事件缓冲。
3. **root 操作的唯一入口**：`provision` 的四个操作都只能经它触发。控制面没有 worker 服务器的 shell，也没有 ssh。
4. **文件与只读访问**：文件面板的列目录、预览、下载都经 Agent 执行，并在这里做路径白名单校验（§12.4）。

鉴权是双向的，缺一不可：

| 方向           | 手段                                                                                                                                |
|----------------|-------------------------------------------------------------------------------------------------------------------------------------|
| 控制面 → Agent | 控制面用一次性 join token（存在 K8s Secret，Agent 启动时写入本地文件 0600）发起连接，Agent 校验 token 后建立长连接                  |
| Agent → 控制面 | Agent 用客户端证书（由集群内私有 CA 签发，证书轮换期为 90 天）证明身份，控制面按证书里的 `server_id` 查 `worker_servers` 表确认在册 |
| 传输           | 必须 TLS；允许走公司内网自签 CA，不允许明文 WS                                                                                      |

设计上刻意没有采用“控制面直接 ssh 到宿主机执行 sudo”。原因是：那会把集群的私钥变成一把能登录所有 worker 服务器的万能钥匙，而
Pod 是被攻击面更大的一侧。反过来，Agent 出站连接让 worker 服务器保持只读网络地位。

## 9. Workspace

### 9.1 概念

workspace 是“一个项目目录 + 一组默认配置”。会话属于 workspace，继承它的默认模型、skills 开关、MCP 绑定。

### 9.2 创建

创建由控制面发起，实际建目录的动作在 worker 服务器上完成（Worker Agent → `provision`）。

创建参数：

- 名称（展示用，允许中文）。
- 可选描述。
- 模板：空白 / Git 仓库 / 公司模板。
- 默认模型、思考级别。
- 启用的公司 skills。
- 绑定的 MCP（公司目录里的条目 + 用户自己的条目）。

创建流程：

1. 控制面校验配额、名称、slug 唯一。
2. 经 Worker Agent 调用 `provision` helper 创建目录：`workspaces/<workspace_id>`，属主 `xiaoli-u-x:xiaoli`，权限 0770
   setgid。这一步失败时 DB 不写，避免出现“有记录没目录”。
3. 写 DB。
4. Git 模板：Worker Agent 启动一个短生命周期的 provisioning 进程（同一个 `run-worker` 包装器的 `setup` 模式，不加载
   agent），以用户身份执行 `git clone`，把进度经 WSS 上报控制面再转 SSE；失败则标记 `failed`，目录保留供排查。`setup` 只接受校验过的
   `https://` 或 `ssh://` Git URL，拒绝本地路径和 shell 片段。
5. 模板复制：由 provisioning 进程以用户身份从 worker 服务器本地的 `shared/templates/<name>` 复制，排除 `.git`
   和大文件；避免文件属主变成 `xiaoli`。

路径不随展示名变化，避免会话、文件索引和用户书签失效。

### 9.3 操作

- 重命名：只改展示名。
- 归档：从侧栏隐藏，会话仍可搜索；可以恢复。
- 删除：二次确认；停止该 workspace 的所有会话 worker；会话记录归档或删除；目录移到 `trash/`，30 天后清理。DB 标记删除，但保留审计。
- 配额：workspace 数量、总字节数；超限时禁止新建，已有 workspace 仍可读写。

### 9.4 默认配置

workspace 设置存在 DB：

```text
default_model, default_thinking
enabled_company_skills[]
mcp_bindings[]（引用 mcp_servers.id）
tools_denylist[]
```

不把密钥写进 workspace 的 `.pi/mcp.json`。`.pi/settings.json` 仍然允许用户放非敏感配置，但模型、工具开关、MCP
和扩展由控制面显式传入并优先：

- `.pi/settings.json` 不能改变平台选定的模型和工具禁用列表。
- `.pi/extensions` 被禁用，避免 workspace 文件扩展平台能力。
- `.pi/mcp.json` 不读取；MCP 只来自控制面的三层配置。
- `.pi/skills` 和 `AGENTS.md` 保留，用户可以写项目自己的 skill 和说明。

### 9.5 并发编辑

首版允许多个会话共享同一个 workspace 目录。两个会话同时改同一个文件会互相覆盖，这是已知行为，UI 会提示“同一 workspace
的多个会话共享文件”。

后续给 Git workspace 加“每会话一个 worktree”选项：会话创建时 `git worktree add`，结束后合并或丢弃。首版不做。

## 10. Skills

### 10.1 三层

| 层        | 位置                                | 谁能改     | 用途                             |
|-----------|-------------------------------------|------------|----------------------------------|
| 公司      | `/srv/xiaoli/shared/skills/<name>/` | 管理员     | 统一规范、内部工具说明、合规要求 |
| 用户      | `<user>/agent/skills/<name>/`       | 用户       | 个人常用流程                     |
| workspace | `<workspace>/.pi/skills/<name>/`    | 用户/agent | 项目专属                         |

加载优先级按 pi 的规则：workspace > 用户 > 公司；名称冲突时保留先发现的，UI 显示冲突和实际生效来源。

### 10.2 安装

- 公司 skill：管理员上传 zip/tar 或填 Git 地址；服务端解压到临时目录，校验：
    - 必须包含 `SKILL.md`。
    - frontmatter 的 `name`/`description` 合法。
    - 拒绝绝对路径、`..`、符号链接、设备文件。
    - 文件数、解压后大小、单文件大小限制。
    - 通过后移到 `shared/skills/`，属主 `xiaoli`，权限 0755，用户只读。
- 用户 skill：同样的校验，写到用户 `agent/skills/`；由控制面以 `xiaoli` 通过组权限写入（`agent/` 是 0770）。
- workspace skill：用户在 workspace 里直接放，或通过 skill 上传接口写到 `<workspace>/.pi/skills/`；这个接口独立于只读的文件浏览
  API。

### 10.3 启用与禁用

- 公司 skill 默认对所有人可见；workspace 可以关闭。
- 用户 skill 默认启用；用户可关闭。
- workspace skill 默认启用。
- worker 的 `skillsOverride` 根据 DB 的 `workspace_skills` 和 `skills.enabled` 过滤，不修改 `SKILL.md`。
- UI 显示：名称、描述、来源、路径、是否启用、冲突提示。

### 10.4 安全

Skill 是给模型的指令，不是受信任代码；但它可以带脚本，agent 可能执行。公司 skill 必须人工审核后入库。用户 skill 只影响自己的账号和
workspace，风险由用户承担。

## 11. MCP

### 11.1 三层

| 层        | 谁配   | 例子                                     |
|-----------|--------|------------------------------------------|
| 公司      | 管理员 | 内部知识库、工单系统、代码搜索；统一密钥 |
| 用户      | 用户   | 个人 GitHub、个人 Notion                 |
| workspace | 用户   | 项目专用的数据库/文档服务                |

同名条目按 workspace > 用户 > 公司覆盖；高层可以只覆盖 `enabled`/`exposure`，保留低层的连接配置。

### 11.2 存储与密钥

- 非敏感配置存 `config_json`。
- 密钥、token、header 值存 `secrets_enc`，用 `master.key` 做 AES-256-GCM 加密。
- 控制面持有密文；启动 worker 时解密，**经 WSS 下发给 Worker Agent，再经 Agent 转交会话进程的 stdin**；只有 worker
  内存里有明文，不写用户目录，也不进 Agent 的日志。
- UI 和 API 永远不回显密钥，只显示“已设置/未设置”。
- 日志和审计不记录密钥、header、完整 URL 查询串。
- 公司级 MCP 的密钥对该用户的 agent 进程可见（agent 可以读自己的 `/proc` 和环境）。如果这不可接受，需要把公司 MCP
  放到独立代理后，agent 只拿短期 token；首版不做，文档明确。

### 11.3 传输与策略

- 支持 `stdio` 和 streamable HTTP。
- 公司级 `stdio` 只允许管理员配置；用户/workspace 的 `stdio` 由用户自己负责，因为它以该用户的 OS 账号在 **worker 服务器**
  上运行。
- `stdio` MCP 进程跑在 worker 服务器上，受 §16 的宿主加固约束；它和控制面 Pod 不在同一台机器，因此不能依赖集群网络策略来收口，需要在
  worker 服务器本地做限制。
- 全局设置可以禁止用户添加 `stdio`，只允许 HTTP 和公司目录里的条目。
- 连接超时、工具超时、最大工具数可配。
- 首版只启用 `exposure=direct`；工具很多时再加载 `tool_search` 并切换 `deferred`，`codemode` 同理放到后续。

### 11.4 OAuth 的已知限制

pi 的 MCP OAuth 回调默认是 `http://127.0.0.1:<port>/callback`，这个地址在 **worker 服务器**
上。用户的浏览器在另一端，回调无法到达；分机后也不能像单机那样让控制面做反向代理，因为控制面已经没有到 worker 本机的入站路径。

首版策略：

- 支持静态 API key / Bearer header 的 MCP。
- 支持管理员预先完成 OAuth，把 token 作为公司级密钥注入。
- 支持用户粘贴已有 token。
- 不承诺“在网页里点一下完成远程 MCP OAuth”。

要完整支持，需要控制面做 OAuth 回调代理，并替换 pi 的 MCP 凭据存储（`McpOAuthCredentialStore`），或推动 pi 支持公共回调地址。列为后续工作。

## 12. Web 前端

### 12.1 页面

```text
/login
/                          → 重定向到最近 workspace 或空状态
/w/:workspaceId            → workspace 首页（会话列表、创建会话）
/w/:workspaceId/s/:id      → 聊天
/settings                  → 个人设置（密码、skills、MCP）
/admin                     → 管理后台（用户、配额、审计、公司资源）
```

### 12.2 布局

```text
┌────────────────────────────────────────────────────────────┐
│ 顶栏：workspace 切换  模型选择  运行状态  用户菜单          │
├──────────────┬──────────────────────────────┬──────────────┤
│ 侧栏         │ 聊天                          │ 文件面板     │
│              │                              │              │
│ Workspaces   │  消息流                       │  文件树      │
│  - 项目 A    │  工具卡片                     │  预览        │
│  - 项目 B    │  思考折叠                     │  下载        │
│              │                              │              │
│ 会话列表     │  Composer                     │              │
│  + 新会话    │  [输入] [停止/发送] [模型]     │              │
└──────────────┴──────────────────────────────┴──────────────┘
```

移动端：侧栏变抽屉，文件面板变全屏覆盖。

### 12.3 聊天交互

- 用户消息乐观插入；服务端确认后用真实 ID 替换。
- 流式文本、思考、工具调用分别渲染。
- 工具卡片：
    - `read`/`ls`/`grep`：路径、摘要、可展开结果。
    - `edit`/`write`：文件路径、diff、行号。
    - `bash`：命令、退出码、stdout/stderr 摘要，长输出可展开。
    - MCP：服务器名、工具名、参数摘要、结果摘要。
- 运行中：停止按钮；“发送”默认 follow-up（等当前轮结束），按住/下拉可选“立即插入（steer）”。
- 失败：显示原因和“重试”；中断：显示“上次运行被中断”。
- 底部显示本轮 token/费用，点击看会话累计。
- 会话标题：首条消息截断生成，支持重命名；pi 自己设置标题时同步。

### 12.4 文件面板

- 只读：列表、文本预览、图片预览、下载。数据经控制面 → Worker Agent 转发，控制面不直接访问 worker 磁盘。
- 路径限制在 workspace 根目录内；解析真实路径后再校验，防符号链接逃逸。
- 默认隐藏点文件；提供“显示隐藏文件”。
- 大文件不预览，直接下载；文本预览上限 2 MiB，下载上限可配。
- 工具调用的文件路径可点击，跳到文件面板对应位置。

### 12.5 前端技术

- **Vue 3 + TypeScript + Vite**。生产用 `vite build` 输出 `web/dist`，由控制面静态服务；开发时 Vite dev server 只做 HMR
  和代理，不改变生产架构。
- 组件统一用 `<script setup lang="ts">` + Composition API；状态先用 `ref`/`reactive` + composables，暂不引入
  Pinia，等共享状态复杂后再评估。
- 路由用 **Vue Router** 的 history 模式；控制面对非 `/api` 路径回退到 `index.html`，`/api` 和 SSE 不走回退。
- 开发时 Vite 代理 `/api` 到控制面；SSE 也走代理，控制面设置 `Cache-Control: no-cache` 和 `X-Accel-Buffering: no`，避免被缓冲。
- Markdown 用 `marked` + `DOMPurify`；`v-html` 只渲染 sanitizer 之后的内容，禁止原始 HTML。代码高亮可选 `shiki` 或
  `highlight.js`，具体库未锁定。
- SSE 用原生 `EventSource`，封装成 `useSessionEvents` composable；组件卸载时关闭连接，断线重连带 `Last-Event-ID`。
- 样式用 CSS variables/design tokens；组件库不锁定，后续可选 Naive UI 或 Element Plus，不把 UI 库写死进业务组件。
- 测试用 **Vitest + Vue Test Utils + happy-dom/jsdom**；类型检查用 `vue-tsc --noEmit`；浏览器冒烟可选 Playwright。
- 开发环境的 CSP 要放宽 Vite HMR 的内联脚本；生产环境再用 nonce/hash 收紧。

## 13. HTTP 与 SSE API

统一 JSON 错误：

```json
{ "error": { "code": "forbidden", "message": "…", "details": {} } }
```

状态码：`401` 未登录、`403` 无权限、`404` 不存在、`409` 冲突/运行中、`422` 参数错误、`429` 配额或限流。

Fastify 约定：

- 每个路由用 TypeBox schema 声明 `params`/`query`/`body`/`response`，通过 `@fastify/type-provider-typebox` 接入；校验失败由
  `setErrorHandler` 统一转成 400。
- SSE 路由用 `reply.raw` 写响应头并直接写流，绕过 Fastify 的响应序列化；不要对 SSE 启用压缩，设置 `Cache-Control: no-cache`
  和 `X-Accel-Buffering: no`。
- 静态资源用 `@fastify/static` 服务 `web/dist`；Vue Router 的 fallback 用 `setNotFoundHandler`，只对 `GET` 且非 `/api`
  路径返回 `index.html`。
- 业务错误用统一的 `AppError` 类型，错误处理器只暴露 `code`/`message`，不把 SQL、堆栈和密钥返回给浏览器。
- 测试用 `fastify.inject()` 覆盖路由，不需要真的监听端口；SSE 单独用真实连接测试。

### 13.1 认证

| 方法 | 路径               | 说明                                 |
|------|--------------------|--------------------------------------|
| POST | `/api/auth/login`  | 用户名 + 密码；返回用户和 CSRF token |
| POST | `/api/auth/logout` | 撤销当前会话                         |
| GET  | `/api/me`          | 当前用户、角色、CSRF、配额摘要       |
| POST | `/api/me/password` | 修改密码                             |

### 13.2 Workspace

| 方法   | 路径                          | 说明                                  |
|--------|-------------------------------|---------------------------------------|
| GET    | `/api/workspaces`             | 当前用户的 workspace                  |
| POST   | `/api/workspaces`             | 创建（名称、模板、默认模型等）        |
| GET    | `/api/workspaces/:id`         | 详情                                  |
| PATCH  | `/api/workspaces/:id`         | 改名、描述、默认模型、skills/MCP 绑定 |
| POST   | `/api/workspaces/:id/archive` | 归档                                  |
| POST   | `/api/workspaces/:id/restore` | 恢复                                  |
| DELETE | `/api/workspaces/:id`         | 移到 trash（二次确认参数）            |

### 13.3 会话与聊天

| 方法   | 路径                           | 说明                                           |
|--------|--------------------------------|------------------------------------------------|
| GET    | `/api/workspaces/:id/sessions` | 会话列表，支持分页、搜索、归档过滤             |
| POST   | `/api/workspaces/:id/sessions` | 新建会话                                       |
| GET    | `/api/sessions/:id`            | 会话元数据 + 最近消息（`before`/`limit` 分页） |
| PATCH  | `/api/sessions/:id`            | 重命名、归档                                   |
| DELETE | `/api/sessions/:id`            | 删除                                           |
| POST   | `/api/sessions/:id/messages`   | 发送消息；立即返回 `202` 和消息 ID，增量走 SSE |
| POST   | `/api/sessions/:id/abort`      | 停止当前运行                                   |
| POST   | `/api/sessions/:id/compact`    | 手动压缩                                       |
| PATCH  | `/api/sessions/:id/model`      | 切换模型/思考级别                              |
| GET    | `/api/sessions/:id/events`     | SSE 事件流                                     |

SSE 事件格式：

```text
id: 42
event: assistant_delta
data: {"sessionId":"…","seq":42,"kind":"assistant_delta","text":"…"}
```

事件类型：`snapshot`、`status`、`assistant_delta`、`thinking_delta`、`tool_start`、`tool_update`、`tool_end`、`usage`、`title`、
`queue`、`error`、`done`、`heartbeat`。

重连：

- 客户端带 `Last-Event-ID`。
- 控制面每个会话保留最近 2000 条事件（内存，约 5 分钟）。
- 如果 `Last-Event-ID` 还在缓冲内，只补发缺失事件。
- 否则发 `snapshot`：会话状态、最近 N 条消息、当前流式文本、模型、队列。
- 每 15 秒发一次 heartbeat，防止代理断开。

### 13.4 文件

| 方法 | 路径                                     | 说明          |
|------|------------------------------------------|---------------|
| GET  | `/api/sessions/:id/files?path=`          | 列目录        |
| GET  | `/api/sessions/:id/files/stat?path=`     | 文件信息      |
| GET  | `/api/sessions/:id/files/content?path=`  | 文本/图片预览 |
| GET  | `/api/sessions/:id/files/download?path=` | 下载          |

所有路径相对于会话所属 workspace；服务端做规范化、真实路径校验和大小限制。

### 13.5 Skills 与 MCP

| 方法   | 路径                       | 说明                            |
|--------|----------------------------|---------------------------------|
| GET    | `/api/skills?workspaceId=` | 三层 skills 及生效状态          |
| POST   | `/api/skills`              | 上传/安装用户或 workspace skill |
| PATCH  | `/api/skills/:id`          | 启用/禁用                       |
| DELETE | `/api/skills/:id`          | 删除用户/workspace skill        |
| GET    | `/api/mcp?workspaceId=`    | 三层 MCP 及生效状态             |
| POST   | `/api/mcp`                 | 新增用户/workspace MCP          |
| PATCH  | `/api/mcp/:id`             | 修改、启停                      |
| DELETE | `/api/mcp/:id`             | 删除                            |
| POST   | `/api/mcp/:id/test`        | 测试连接、返回工具列表          |

### 13.6 管理

| 方法      | 路径                         | 说明                       |
|-----------|------------------------------|----------------------------|
| GET/POST  | `/api/admin/users`           | 列表/创建                  |
| PATCH     | `/api/admin/users/:id`       | 改名、角色、禁用、重置密码 |
| GET/PATCH | `/api/admin/users/:id/quota` | 配额                       |
| GET       | `/api/admin/usage`           | 用量汇总                   |
| GET       | `/api/admin/audit`           | 审计查询                   |
| GET/POST  | `/api/admin/mcp`             | 公司 MCP 目录              |
| GET/POST  | `/api/admin/skills`          | 公司 skills                |
| GET/PATCH | `/api/admin/settings`        | 默认模型、工具策略等       |

## 14. 模型接入、用量与配额

### 14.1 模型接入

推荐公司统一走模型网关（如 LiteLLM 或内部 OpenAI-compatible 网关）：

- 控制面为每个用户创建网关虚拟 key，设置预算。
- key 加密存 DB；启动 worker 时写入该用户 `agent/auth.json`（0640），或通过 `models.json` 配置自定义 provider。
- key 只对该用户可见；用户不能拿到别人的 key。
- 管理员配置允许的模型列表；用户在列表内切换。
- 如果暂时没有网关，才使用共享 key，并明确记录风险：任何用户都能从自己的 agent 进程里读到它。

### 14.2 用量

每轮结束记录：

```text
input_tokens, output_tokens, cache_read, cache_write, cost_usd, model
```

来源：pi 的 assistant message usage / `getSessionStats()`。价格来自模型目录；没有价格时记 tokens，费用为空，由管理员补价格表。

### 14.3 配额

按用户：

- 每月 token 上限、每月费用上限。
- 同时运行会话数上限（默认 2）。
- workspace 数量上限、总存储上限。

执行点：

- 发消息前检查：超限返回 `429`，并说明原因。
- 启动 worker 前检查并发数。
- 每轮结束写 `usage_events`；达到 80% 在 UI 提示，达到 100% 拒绝新运行。
- 发消息和启动 worker 的准入在控制面按用户串行化（每用户一个 async lock）；月度用量在事务里 `SELECT ... FOR UPDATE` 锁
  `quotas` 行，再写 `usage_events`。
- 单控制面节点下不会超并发；将来多节点时再加 `active_runs` 表做跨节点租约，首版不做。
- 存储配额通过定时扫描 workspace 大小和上传时检查，不是硬实时；超限后提示并阻止新上传。

管理员可以给单个用户覆盖配额，或临时提高。

## 15. 审计与隐私

### 15.1 审计事件

只记录控制面动作：

- 登录成功/失败/退出、密码修改/重置。
- 用户创建、禁用、启用、删除。
- workspace 创建、归档、恢复、删除。
- 会话创建、删除、重命名、归档；消息发送（只记 session id、字数、模型，不记正文）；停止、压缩。
- MCP/skill 的增删改、启用/禁用、测试。
- 管理员修改设置、配额。
- 文件下载（路径、大小）。

不记录：消息正文、工具参数全文、工具输出全文、密钥、cookie。

### 15.2 隐私边界

- 普通用户只能访问自己的 workspace 和会话。
- 管理员后台不提供“查看某人的聊天记录/文件”功能。
- 服务端进程和运维人员有文件系统权限，这是不可避免的；通过服务器登录审计和最小权限控制。
- 备份加密；备份访问单独授权。
- 删除用户时，数据保留 30 天供恢复，之后归档/删除；审计保留更久。

## 16. 安全设计

威胁模型：

- 内部用户可能好奇或故意尝试读别人的文件。
- agent 会执行 workspace 里的代码和 MCP 返回的内容，可能被 prompt injection 利用。
- MCP 服务器可能是外部服务，返回不可信内容。
- 浏览器端渲染模型输出，存在 XSS 风险。
- 服务端是最高权限点。

控制措施：

| 风险         | 措施                                                       |
|--------------|------------------------------------------------------------|
| 跨用户读文件 | 每用户 Unix 账号 + 目录权限；worker 以用户身份运行         |
| API 越权     | 每个资源 owner 校验；admin 也不默认读正文                  |
| CSRF         | SameSite=Lax + CSRF token + Origin 校验                    |
| XSS          | Markdown sanitizer、CSP、禁止原始 HTML、工具输出转义       |
| 路径穿越     | 规范化 + 真实路径前缀校验 + 拒绝符号链接逃逸               |
| 命令注入     | worker 启动用 argv，不经 shell；所有用户输入只作为数据     |
| 密钥泄露     | AEAD 加密存储；API 不回显；日志脱敏；不写用户目录          |
| 登录暴力破解 | scrypt + 限流 + 锁定                                       |
| 资源耗尽     | worker 上限、空闲回收、并发配额、上传大小限制、请求体限制  |
| 供应链       | 依赖锁定；新依赖评审；不在启动时执行用户上传的代码         |
| 网络滥用     | 首版不做出口控制；记录为后续策略项                         |
| 服务端被攻破 | 承认服务端是可信边界；靠主机加固、最小化暴露面、审计和备份 |

HTTP 安全头：`Content-Security-Policy`（禁止 inline script，按需 nonce）、`X-Content-Type-Options: nosniff`、
`Referrer-Policy`、`Permissions-Policy`、HSTS（在 TLS 终止层）。

主机加固：`fs.protected_hardlinks=1`、`fs.protected_symlinks=1`、`kernel.yama.ptrace_scope>=1`；`xiaoli-u-*` 账号 `nologin`
、不允许 SSH；`xiaoli` 账号只运行服务，不交互登录。

## 17. 部署与运维

### 17.1 形态

三块，三个位置：

```text
公司 K3s 集群
  Deployment  xiaoli-control-plane   副本 1，2 个容器：control-plane + 一个 sidecar 可选
  Service     xiaoli-control-plane   ClusterIP
  Ingress     xiaoli.litchi.corp     TLS，SSE 不缓冲
  Secret      xiaoli-secrets         DATABASE_URL、master.key、join token、CA
  Job         xiaoli-migrate         每次发布前跑迁移

MySQL 8.0+（托管实例或集群内 StatefulSet）
  xiaoli_app / xiaoli_migrate 两个账号，远程必须 TLS

Worker 服务器（独立 Linux 主机，不进 K8s）
  xiaoli-agent.service   User=xiaoli，systemd，Restart=on-failure
  /opt/xiaoli/           应用代码、run-worker、provision
  /srv/xiaoli/           用户数据（§7）
```

**控制面为什么副本数必须是 1**：Worker Manager 持有到 Worker Agent 的长连接和 SSE
环形缓冲，两者都在进程内存里。多副本需要把这两样都放到外部（Redis/Postgres），首版不做，K8s 侧的 `replicas` 固定为 1，滚动发布用
`Recreate` 策略，避免新旧 Pod 同时连 Agent。

**为什么 worker 不放进 K3s**：worker 需要创建 `xiaoli-u-*` 宿主账号、按 UID 切用户、依赖 `fs.protected_*` 这类宿主内核参数。进容器就要开
`hostPID`、`privileged` 或做 uid 映射，反而扩大攻击面。worker 服务器继续用 systemd 管理，镜像化只做应用代码部分。

MySQL 访问账号不变：

- `xiaoli_app`：只对 `xiaoli` 库有 `SELECT/INSERT/UPDATE/DELETE`；
- `xiaoli_migrate`：额外有 DDL 权限，只在迁移 Job 里使用。

反代：K3s 内置 Traefik 即可，或用集群外 Caddy。它在架构上多了“反代”一环，但职责和原来相同：TLS、请求体上限、SSE 不缓冲、超时。

镜像：控制面和 `web/dist` 打**同一个镜像**，静态资源由控制面用 `@fastify/static` 提供。不单独跑一个前端容器，因为前端没有运行逻辑，分成两个容器只多一个
Service 和一次跨 Pod 调用。

### 17.2 初始化

分两组，顺序不能颠倒：先有 worker 服务器并注册，控制面才能连上它。

worker 服务器：

1. 创建 `xiaoli` 用户和组、`xiaoli-workers` 组。
2. 安装 Node.js 22.19+（推荐 24 LTS）。
3. 写 sudoers 规则，部署 root 所有的 `run-worker` 和 `provision` 包装脚本。
4. 部署 `xiaoli-agent` 二进制与 `/etc/xiaoli/agent.env`，写入控制面地址和 join token（0600）。
5. 设置 `umask 0027`，开启 `fs.protected_hardlinks`、`fs.protected_symlinks`、`kernel.yama.ptrace_scope`。
6. 启动 Agent，确认它能出站连上控制面并出现在 `worker_servers` 表。

K3s 集群：

1. 建 `xiaoli` 库和两个 MySQL 账号。
2. 生成 `master.key`、join token、私有 CA；写进 `Secret xiaoli-secrets`。
3. 构建镜像并早期推送；`xiaoli-migrate` Job 跑迁移。
4. 部署控制面 Deployment、Service、Ingress。
5. CLI 创建第一个管理员，自检。
6. 在 Worker Agent 上执行一次 `provision create-user` 验证闭环。

自检项：

- 控制面能建 WSS 连接到 Worker Agent，证书校验通过；非法 join token 被拒。
- Agent 能对 `xiaoli-workers` 组执行 `run-worker`。
- Agent 能执行 `provision`，且 helper 拒绝非法用户名和越界路径。
- 目标用户不在 `xiaoli` 组；用户目录权限正确；两个测试用户互相读不到。
- 控制面重启后，正在运行的会话不中断，前端能重连补到事件。
- MySQL 可连接，迁移版本正确，备份可做。
- SSE 经 Ingress 不缓冲（`proxy_buffering off` 或对应的 Traefik 注解）。

### 17.3 备份

- MySQL：每日逻辑备份 `mysqldump --single-transaction --routines --triggers --events`，或 XtraBackup 物理备份；保留 14 天。
- 开启 binlog，保留 7–14 天，支持时间点恢复（PITR）。K3s 集群侧另需备份 `Secret`（用 SealedSecrets 或外部保管），它不随 MySQL
  备份走。
- worker 服务器用户目录：每日增量备份（restic/rsync），加密，保留 30 天。这是**唯一的正文副本**，备份目标必须和 worker
  服务器不在一台机器上。
- `master.key` 单独备份；丢了就无法解密 MCP 密钥。
- 恢复演练每季度一次，至少覆盖“MySQL + worker 用户目录 + master.key”一起恢复。
- 一致性：MySQL 和文件不是原子快照；用文件系统快照（LVM/ZFS）同时拍，或接受少量不一致并在恢复时以 JSONL 为准。

### 17.4 升级

控制面可以滚动发版，worker 不能：

1. 备份 MySQL、`master.key` 和 worker 用户目录。
2. 构建并推送新镜像；`xiaoli-migrate` Job 跑迁移；迁移只向前，回滚靠备份。
3. 更新 Deployment（`Recreate`），等待健康检查通过，抽查一个会话恢复。
4. 控制面发版期间会话 worker 不退出，前端靠重连恢复。

worker 服务器升级（通常围绕 pi SDK）：

1. 排空：Agent 停止接受新会话，空闲会话按 `shutdown_session` 回收。
2. 备份用户目录。
3. 更新 `/opt/xiaoli` 代码与 `pi` 版本，重启 `xiaoli-agent`。
4. Agent 重连控制面，上报新的 `pi_version`；抽查一个会话恢复。
5. 失败则代码与 pi 版本回滚到上一份，用户目录未动。

pi SDK 版本要锁定；升级前跑会话恢复、MCP、skills 的回归测试。**控制面和 worker 的 pi 版本允许短暂不一致**
，但协议帧格式要兼容：会话进程的事件集合是平台定义的（§8.3），不直接把 pi 的内部事件透给控制面。

### 17.5 监控

- 结构化日志：请求 ID、user_id、session_id、worker_id、耗时、错误码；不记正文和密钥。控制面日志进集群日志系统，Agent 日志留
  worker 服务器本地并转发。
- 指标：活跃 worker、SSE 连接、队列长度、首 token 延迟、轮次耗时、错误率、磁盘、DB 大小。
- 健康检查：`/healthz` 检查 MySQL `SELECT 1`、连接池；`/readyz` 额外检查至少一个 Worker Agent 在线。
- 指标：MySQL 连接池使用率、慢查询、锁等待、复制延迟（如果上主从）。
- 告警：Agent 心跳中断、worker 启动失败率、磁盘 80%、MySQL 连接池耗尽、慢查询、登录失败激增。

### 17.6 网络策略

| 来源       | 目标     | 端口 | 说明                         |
|------------|----------|------|------------------------------|
| Agent      | 控制面   | 443  | 出站 WSS，唯一必需的反向连接 |
| 控制面     | MySQL    | 3306 | TLS                          |
| 用户浏览器 | Ingress  | 443  | HTTPS + SSE                  |
| 用户浏览器 | 外部 MCP | 443  | 由 worker 代发，见下         |

worker 服务器**不需要任何入站端口**（sshd 仅供运维，可限制到跳板机）。这一点是刻意换来的：如果让控制面连 Agent，就得在 worker
服务器上开端口并暴露给集群网段，安全边界反而更难画。

外部 MCP 和模型请求都由 worker 服务器出站，控制面不代理。因此出口防火墙策略落在 worker 服务器上，控制面 Pod 的内网访问面可以更小。

## 18. 代码结构

仓库分成三个相互独立的包，依赖不交叉：控制面不装 pi SDK，worker 不装 fastify 和 MySQL 驱动。

```text
xiaoli/
  package.json                 根脚本：dev:server / dev:web / build:* / check
  docker-compose.yml           本地开发：MySQL + worker 容器
  docs/
    design.md
    local-dev.md
  deploy/
    dev/                       本地开发用（worker 容器、MySQL 初始化）
    k3s/                       生产：Deployment、Service、Ingress、迁移 Job
    worker/                    生产：systemd、sudoers、install.sh
  server/                      包一：控制面（部署在 K3s）
    package.json               依赖 fastify、kysely、mysql2
    tsconfig.json
    src/
      index.ts                 启动入口
      config.ts                环境变量和路径
      http/
        server.ts              Fastify 实例、插件、错误处理
        hooks.ts               鉴权、CSRF、限流
        plugins/               db、auth、sse、static
        routes/                auth、workspaces、sessions、files、skills、mcp、admin
      store/
        db.ts                  Kysely + mysql2 连接池、事务、迁移
        migrations/
        repositories/
      auth/                    password.ts、sessions.ts、csrf.ts
      domain/                  users、workspaces、sessions、quotas、audit、usage
      worker/
        sessionManager.ts             WSS 客户端、会话调度、心跳与重连
        protocol.ts            控制面 ↔ Agent 的帧类型和编解码
        ring.ts                每会话事件环形缓冲（SSE 用）
      scripts/
        create-admin.ts
        backup.ts
        rotate-master-key.ts
    test/
      unit/
      integration/
  agent/                       包二：worker 侧（部署在 worker 服务器）
    package.json               依赖 @earendil-works/pi-coding-agent
    tsconfig.json
    src/
      daemon.ts                Worker Agent 入口：加载配置、启动服务、处理退出信号
      config.ts                环境变量与固定路径
      sessionManager.ts               会话进程调度：启动/复用/回收，事件与日志向上冒泡
      session/
        session.ts             单个会话进程的生命周期：启动、转发指令、收集事件
        session-proc.ts        会话进程入口：AgentSession 创建/恢复、事件归一化
      protocol/
        protocol.ts            会话摘要、REST 请求体、上行帧类型（与控制面协议字段对齐）
        frames.ts              Agent ↔ 会话进程的帧类型与编解码
        ring.ts                每会话事件环形缓冲（断线补发用）
      http/
        server.ts              Fastify 实例、鉴权 hook、错误处理、路由注册、心跳与回收
        routes/
          types.ts             路由层共用的请求体与依赖类型
          system.ts            healthz、provision、只读文件
          sessions.ts          会话指令：ensure、shutdown、prompt/abort/compact、model
          events.ts            WS 事件流：订阅、补发、广播
      provision.ts             root 操作的转发（sudo + provision 脚本）
      files.ts                 只读文件访问：列目录、预览、下载
      paths.ts                 路径解析与穿越校验、系统账号命名
    test/
  web/                         包三：前端（只通过 HTTP/SSE 通信）
    package.json
    vite.config.ts
    tsconfig.web.json
    index.html
    src/
      main.ts
      App.vue
      router.ts
      api/                     HTTP 与 SSE 客户端
      components/
      composables/             如 useSessionEvents
      views/
      styles/
```

约定：

- 三个包各自 `npm install`，各有自己的 `tsconfig.json`；根 `package.json` 只做脚本转发，不启用 npm workspaces。
- 控制面和 worker 的代码**不共享模块**。它们之间唯一的契约是 WSS 帧协议（`server/src/worker/protocol.ts` 与
  `agent/src/protocol/protocol.ts` 的字段定义），两边各自实现，靠集成测试（§19.2b）保证一致。
- 部署位置决定代码位置：`server/` 进 K3s 镜像，`agent/` 进 worker 服务器，`web/`
  构建产物随控制面镜像分发。一个文件如果两边都需要，说明设计有问题，应该改成经协议传递。
- 开发时用 Vite dev server 代理 `/api` 和 SSE；生产 `vite build` 到 `web/dist`，由控制面静态服务，不额外跑前端 Node 进程。
- `agent/` 的编码风格与仓库根 AGENTS.md 一致：只能用可擦除的 TypeScript 语法，构建走 `tsc`，不做打包。
- 不在 app 里复制 pi 的 agent 逻辑；控制面只做编排、权限和 UI，worker 只做 pi 生命周期和协议适配。

## 19. 测试策略

### 19.1 单元

按包分开跑，测试 AI 代码不和部署代码混在一起。

`server/`（控制面）：

- 密码哈希、校验、参数升级。
- 会话 token、CSRF、限流。
- 路径规范化、符号链接逃逸、大小限制。
- MCP 三层合并优先级、禁用覆盖、密钥脱敏。
- skill 过滤和冲突。
- 配额计算、用量聚合。
- WSS 帧编解码、环形缓冲的读写与越界。

`agent/`（worker 侧）：

- `run-worker` 的参数校验（模式、ID 格式、身份检查）——用 node:test 直接跑脚本。
- `provision` 的操作白名单与路径越界拒绝。
- pi 事件到平台事件的归一化映射。
- 每会话环形缓冲的容量和淘汰。
- 会话进程的 `init` → `ready` 握手。

### 19.2 集成

使用 faux provider 或本地假 OpenAI 服务，不需要真实 key。数据库用独立的 MySQL 测试库/schema，每个测试文件自己建表、清数据，不共享开发库；HTTP
用 `fastify.inject()`。

- 迁移从空库跑通：MySQL 测试库、K3s 迁移 Job 两种入口。
- 登录 → 建 workspace → 建会话 → 发消息 → SSE 收到文本和工具事件。
- 停止运行、steer、follow-up。
- 服务端重启后会话恢复。
- worker 崩溃后状态和重试。
- MCP 假服务器连接、工具出现、禁用后消失。
- skill 安装、启用、禁用后系统提示变化。
- 文件 API 的路径逃逸和大小限制。
- 管理员禁用用户后会话失效。
- `agent/` 用 faux provider 单独跑通一次完整会话（不经过控制面），确认 pi SDK 在这台机器上可用。

### 19.2b 分机链路

控制面与 Worker Agent 之间是新的故障面，必须单独测：

- 控制面重启：正在运行的会话不中断，重连后补发事件。
- Agent 重启：会话进程被清理，控制面在心跳超时后标 `interrupted`。
- 网络抖动：WSS 断开 5 分钟后重连，事件缓冲命中与超限两种路径都走 `snapshot`。
- 鉴权：错误 join token、过期客户端证书、未注册的 `server_id` 都被拒绝。
- 指令幂等：`ensure_session` 重复下发不产生第二个进程。

用进程内的假 Agent 跑单元级用例，再在专用测试机跑一次真实 WSS 链路。

### 19.3 隔离测试（Linux）

CI 里创建两个临时系统用户成本高，可以：

- 单元测试校验目录模式、sudoers 规则、runner 参数。
- 在专用测试机跑脚本：两个用户互相 `cat` 对方目录必须失败；worker 以正确 uid 运行。
- 本地可用 `docker compose` 的 worker 容器替代专用测试机（容器是 `privileged`，能真实建账号和切用户），见
  `docs/local-dev.md`。
- 验收清单里保留人工步骤。

### 19.4 前端

- 组件测试用 **Vitest + Vue Test Utils + happy-dom/jsdom**；不引入过重的 E2E 框架。
- 浏览器冒烟：登录、发消息、工具卡片、文件面板、断线重连；可选 Playwright。
- XSS 用例：模型输出包含 `<script>`、`<img onerror>`、`javascript:` 链接，确认 `DOMPurify` 之后不执行。
- SSE composable 的单元测试：连接、重连、卸载时关闭、`Last-Event-ID` 透传。

### 19.5 负载

- 50 个并发会话、每会话 10 轮，观察内存、CPU、首 token 延迟、SSE 连接数。
- 验证 worker 上限和空闲回收；这些上限现在由 Agent 执行，要看 Agent 侧的真实计数。
- 观察 WSS 链路开销：增量合并窗口下的实际带宽和单连接 CPU。
- 验证 MySQL 写入和连接池不成为瓶颈；打开慢查询日志观察。

## 20. 里程碑

按一个工程师估算，可并行的地方可压缩。

| 阶段 | 内容                                                                                                                         | 产出                                            | 时间   |
|------|------------------------------------------------------------------------------------------------------------------------------|-------------------------------------------------|--------|
| M0   | 设计评审、确认开放问题                                                                                                       | 本文档定稿                                      | 1–2 天 |
| M1   | 三个包的骨架：server 的配置/迁移/登录/CLI，agent 的 Worker Agent + WSS 协议 + 会话进程，本地 compose 环境，faux 模型跑通聊天 | 能登录，能在一个固定 workspace 里聊天（假模型） | 2 周   |
| M2   | workspace/session 管理、SSE 重连、文件浏览、会话恢复                                                                         | 用户可以建 workspace、开会话、看文件            | 1 周   |
| M3   | skills 三层、MCP 三层、配置 UI、密钥加密                                                                                     | 公司/用户/workspace 资源生效                    | 1.5 周 |
| M4   | 管理后台、配额、用量、审计、安全加固                                                                                         | 可内部试运行                                    | 1 周   |
| M5   | K3s 清单与镜像、Worker 服务器部署脚本、Ingress、备份、监控、隔离验收、试点                                                   | 生产可用                                        | 1.5 周 |

总计约 6.5–8 周（比单机方案多约 1 周，主要是 Worker Agent、WSS 协议和两套部署）。真实模型接入和公司网关联调通常比预估多 3–5
天。

## 21. 风险与开放问题

### 21.1 风险

| 风险                                      | 影响                             | 缓解                                                                       |
|-------------------------------------------|----------------------------------|----------------------------------------------------------------------------|
| 系统账号和 sudo 的运维复杂度              | 部署容易出错                     | 提供 `doctor` 自检、provision 脚本、最小 sudo 规则、部署文档               |
| worker 内存开销                           | 并发高时 OOM                     | 全局 worker 上限、空闲回收、单 worker 内存上限、队列                       |
| 同一 workspace 多会话冲突                 | 文件互相覆盖                     | UI 提示；后续 Git worktree                                                 |
| 远程 MCP OAuth 不可用                     | 部分 MCP 接不了                  | 首版只支持静态 token；文档明确；后续做 OAuth 代理                          |
| 公司级 MCP 密钥对用户 agent 可见          | 内部横向风险                     | 用独立代理/短期 token；或只允许管理员使用敏感 MCP                          |
| 密码登录强度                              | 账号被盗                         | 强密码、限流、锁定、可选 TOTP；尽快接 SSO                                  |
| 控制面单副本                              | 发版或崩溃期间前端短暂不可用     | `Recreate` 策略 + 快速重启；会话进程不受影响；明确 SLA                     |
| worker 服务器单点                         | 该机上所有会话中断，用户无法开工 | 首版接受；服务器崩溃恢复后按 JSONL 续聊；后续加第二台 worker 和按容量调度  |
| 控制面与 worker 之间网络抖动              | 事件丢失、状态不一致             | WSS 心跳 + 事件环形缓冲 + `snapshot` 兜底；连续失败标 `interrupted`        |
| 越权调用 Worker Agent                     | 可操作其他用户目录               | 双向 TLS + join token + 单机白名单；Agent 只执行白名单指令                 |
| 跨机两套版本不一致                        | 协议不兼容                       | 事件集合由平台定义；控制面与 Agent 各自锁定版本，先发布 Agent 再发布控制面 |
| MySQL 连接池耗尽或慢查询                  | 控制面不可用                     | 连接池上限、超时、慢查询日志、健康检查；关键查询加索引                     |
| pi 升级导致会话格式变化                   | 恢复失败                         | 锁定版本；升级回归；保留旧版本回滚                                         |
| server 与 agent 的协议出现分叉            | 两端对不上帧                     | 协议字段在两边各自定义，靠集成测试（§19.2b）守；禁止跨包 import            |
| worker 容器依赖 pi SDK 版本与控制面不一致 | 行为差异                         | 两边各自 `package.json` 锁版本；发布时核对 `pi_version`（§17.5）           |
| SSE 被反代缓冲                            | 看起来“不流式”                   | 反代配置 `proxy_buffering off`、`X-Accel-Buffering: no`；启动自检          |

### 21.2 开放问题

1. 是否要求 TOTP？如果公司安全基线要求，建议 M1 就加。
2. SSO 的时间表？如果三个月内要接，表结构和登录抽象现在就按可替换设计。
3. 是否需要团队共享 workspace？如果需要，数据模型要加 `workspace_members` 和角色，首版不做。
4. agent 是否允许访问公网？如果需要限制，要加出口代理或网络策略。
5. 用户/workspace 级 `stdio` MCP 是否允许？它等于让用户在该账号下执行任意命令（本来 bash 也能），但公司政策可能要求只允许管理员配置。
6. 会话和审计的保留期？删除用户后数据保留多久？
7. 公司是否有统一模型网关？如果没有，先接哪家 provider？
8. UI 语言：中文、英文还是双语？
9. 是否需要图片输入/附件？pi 支持图片，但会增加上传、存储和审计面。
10. 是否需要每会话 Git worktree？如果用户主要是代码场景，建议 M2 后加。
11. worker 服务器放在哪个网段？需要能出站到控制面、模型网关和外部 MCP，但不能访问内部敏感网段。
12. 是否采用托管 MySQL，还是集群内 StatefulSet？托管实例能省掉备份和 PITR 的运维。
13. Worker Agent 是否要暴露 Prometheus 指标端点？如果不要，指标走控制面转出。
14. 是否需要多台 worker 服务器？如果需要，首版就要在 Agent 侧预留容量上报和手工分配。

## 22. 验收标准

首版上线前必须满足：

1. 两个测试用户互相无法通过 API 或 agent bash 读取对方目录。
2. 控制面 Pod 重启后，正在运行的会话不中断，前端重连能补齐事件。
3. Worker Agent 重启后，该机上的会话被标为 `interrupted`，用户能重试并从 JSONL 恢复。
4. 用户能创建 workspace，在 workspace 内创建会话，流式看到回答和工具调用。
5. 停止、steer、follow-up 行为正确；断线重连能恢复当前状态。
6. 控制面和 worker 各自重启后，历史会话都能打开并继续对话。
7. 用户级和 workspace 级 skill 能安装、启用、禁用，模型系统提示随之变化。
8. 公司级、用户级、workspace 级 MCP 能连接；同名覆盖和禁用生效；密钥不出现在 API 响应和日志。
9. 文件浏览只能访问当前 workspace，路径穿越和符号链接逃逸被拒绝；控制面不直接读 worker 磁盘。
10. 管理员能建号、禁用用户、重置密码、查看用量和审计；禁用后现有会话立即失效。
11. 配额超限返回明确错误；管理员可调整。
12. 备份能恢复 DB、worker 用户目录和 `master.key`；恢复后至少一个会话可继续。
13. 登录、CSRF、XSS、限流的基本安全用例通过。
14. 50 并发会话的负载测试在 worker 服务器上不 OOM，首 token 延迟可接受。
15. 错误 join token 和过期证书无法建立 WSS 连接；未注册的 Agent 连不上控制面。

## 23. 一句话总结

控制面（Node + Fastify + MySQL）部署在 K3s，管用户、workspace、会话和权限；worker 部署在独立服务器，经 WSS 由 Worker Agent
调度，每个会话用一个以用户独立 Unix 账号运行的 pi worker；workspace 和会话 JSONL 都在 worker 服务器上，MCP/skills
三层配置由控制面注入；控制面没有任何 root 能力和用户数据，隔离靠 OS 账号而不是 API 检查；先做控制面单副本、worker 单机、私有
workspace、只读文件浏览，再逐步加共享、OAuth、多 worker 和更强沙箱。
