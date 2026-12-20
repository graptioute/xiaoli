# 本地开发环境

用 Docker 跑 MySQL 和 worker 服务器容器，控制面在宿主机直接 `npm run dev`。

## 前置

- Docker Desktop（Linux 容器模式）
- Node.js 22.19+

## 一次启动

```bash
# 1. 构建并启动 MySQL + worker
docker compose up -d

# 2. 确认两个容器都健康
docker compose ps

# 3. 安装依赖并构建（两个包各自的依赖是分开的）
(cd server && npm install && npm run build)
(cd agent  && npm install && npm run build)

# 4. 宿主机跑控制面
cd server && npm run dev
```

## 连接信息

| 服务           | 地址                          | 账号                                                 |
|----------------|-------------------------------|------------------------------------------------------|
| MySQL          | `127.0.0.1:3306`，库 `xiaoli` | `xiaoli_app` / `devpassword`                         |
| MySQL 迁移账号 | 同上                          | `xiaoli_migrate` / `devpassword`                     |
| Worker Agent   | `http://127.0.0.1:7000`       | join token 见 `deploy/dev/worker/secrets/join-token` |

控制面的环境变量示例：

```bash
DATABASE_URL=mysql://xiaoli_app:devpassword@127.0.0.1:3306/xiaoli
XIAOLI_AGENT_URL=ws://127.0.0.1:7000/agent
XIAOLI_WORKER_MODE=sudo
```

## worker 容器里有什么

它模拟一台真实的 worker 服务器，不是简化版：

```text
/opt/xiaoli/bin/run-worker    root:root 0755，降权启动会话进程
/opt/xiaoli/bin/provision     root:root 0755，root 操作入口
/opt/xiaoli/app/              agent/ 源码（只读挂载）+ node_modules
/etc/sudoers.d/xiaoli         两条规则，visudo 校验通过
/srv/xiaoli/users/            用户目录
/srv/xiaoli/shared/           公司共享 skills 和模板
```

## 依赖边界

控制面和 worker 的依赖是分开的，对应两个包：

| 包        | 内容                   | 装什么                            |
|-----------|------------------------|-----------------------------------|
| `server/` | 控制面                 | fastify、kysely、mysql2           |
| `agent/`  | Worker Agent、会话进程 | `@earendil-works/pi-coding-agent` |

容器里没有 fastify 和 MySQL 驱动，宿主机上没有 pi SDK。这个边界和 design.md §6.4「worker 不直接访问 MySQL」一致。

进容器看：

```bash
docker compose exec worker bash
id                          # uid=999(xiaoli)  gid=999(xiaoli)  groups=...,1000(xiaoli-workers)
sudo -l                     # 只列出 run-worker 和 provision
```

## 为什么需要 privileged

容器内要创建 `xiaoli-u-*` 系统账号并用 `sudo` 切换用户，这需要真实的 UID 能力。生产环境是直接装到 Linux 主机（
`deploy/worker/install.sh`），不存在这个问题。

**这个容器只能用于本地，不要部署到任何共享环境。**

## 改代码之后

| 改了哪里                        | 怎么生效                                                          |
|---------------------------------|-------------------------------------------------------------------|
| `server/src`（控制面）          | 自动，`npm run dev` 带 `--watch`                                  |
| `agent/src`（Agent / 会话进程） | `cd agent && npm run build`，然后 `docker compose restart worker` |
| `deploy/dev/worker/bin/*`       | `docker compose build worker && docker compose up -d worker`      |
| `docker-compose.yml`            | `docker compose up -d`                                            |

## 重置

```bash
docker compose down -v      # 连数据卷一起删，MySQL 和 /srv/xiaoli 都回到初始状态
```

## 常见问题

**拉不到镜像**：本机 Docker 配了镜像加速 `image.cloudlayer.icu`，偶尔返回 5xx。重试 `docker pull node:22-bookworm` 即可。

**worker 容器起不来**：看 `docker compose logs worker`。如果报 `Cannot find module dist/agent/daemon.js`，先执行
`cd server && npm run build`。

**Linux 主机上的 sudo 问题**：本机是 Windows + Docker Desktop，session 打不开交互终端，sudo 会返回
`a terminal is required to read the password`。这是 sudo 的行为，不是配置错误。控制面走的是 WSS，不经过 sudo；需要手工验证时用：

```bash
docker compose exec -u root worker su -s /bin/bash xiaoli -c '<命令>'
```

**MySQL 端口被占用**：本机已有 MySQL 时改 `docker-compose.yml` 里的端口映射，例如 `127.0.0.1:13306:3306`。

## Worker Agent 的接口

控制面用 Bearer token 调用，token 在 `deploy/dev/worker/secrets/join-token`。

| 方法   | 路径                             | 说明                                                                                                                                       |
|--------|----------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------|
| GET    | `/healthz`                       | 探活，不需要鉴权                                                                                                                           |
| GET    | `/agent/status`                  | 节点负载与活跃会话摘要（控制面 10s 轮询对账与失联判定）                                                                                    |
| POST   | `/sessions`                      | 启动或复用会话进程（幂等，返回 `pid` 与 `epoch`）                                                                                          |
| DELETE | `/sessions/:id`                  | 关闭会话进程                                                                                                                               |
| WS     | `/sessions/:id`                  | 单会话全双工通道（下行 `prompt`/`abort`/`compact`/`set_model`/`shutdown`，上行 `ack`/`event`/`result`/`session_snapshot`/`worker_exited`） |
| POST   | `/provision`                     | root 操作，转调 provision 脚本                                                                                                             |
| GET    | `/files?user_id=&path=`          | 列目录                                                                                                                                     |
| GET    | `/files/content?user_id=&path=`  | 文本预览                                                                                                                                   |
| GET    | `/files/download?user_id=&path=` | 下载                                                                                                                                       |

验证：

```bash
TOKEN=$(cat deploy/dev/worker/secrets/join-token)
curl -s http://127.0.0.1:7000/healthz
curl -s -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:7000/files?user_id=u-abc12345&path="
```

**本地要注意**：`ensure_session` 需要在容器里存在对应的 `xiaoli-u-*` 系统账号，且 `agent` / `sessions` / `workspaces` 需要设置
`setgid`（`2770`）以保证 Worker Agent（`xiaoli` 组）能读写用户进程创建的目录和 `.jsonl` 文件。开发时先手工建一个：

```bash
docker compose exec -u root worker useradd -m -d /srv/xiaoli/users/u-abc12345 xiaoli-u-uabc1234
docker compose exec -u root worker mkdir -p /srv/xiaoli/users/u-abc12345/agent /srv/xiaoli/users/u-abc12345/sessions /srv/xiaoli/users/u-abc12345/workspaces
docker compose exec -u root worker chown -R xiaoli-u-uabc1234:xiaoli /srv/xiaoli/users/u-abc12345
docker compose exec -u root worker chmod 0750 /srv/xiaoli/users/u-abc12345
docker compose exec -u root worker chmod 2770 /srv/xiaoli/users/u-abc12345/agent /srv/xiaoli/users/u-abc12345/sessions /srv/xiaoli/users/u-abc12345/workspaces
```

## session-proc 的当前能力

`agent/src/session/session-proc.ts` 已接上 pi SDK，但**只处理文本**：

| 支持                                     | 不支持（后续版本）                      |
|------------------------------------------|-----------------------------------------|
| `init` / `prompt` / `abort` / `shutdown` | `set_model`、`compact`                  |
| 文本增量、思考增量                       | 图片输入                                |
| 工具事件（read/bash/edit/write）         | MCP、skills 过滤、工具策略              |
| 用量统计                                 | 会话恢复（`session_file` 传了但没测过） |

模型配置通过 `init` 帧的 `provider` / `model` / `api_key` 传入；密钥只在内存里，不落盘。

**本地跑通需要真实模型**：

```bash
# 把 key 放进 worker 容器的环境变量（仅本地开发）
XIAOLI_MODEL_API_KEY=sk-xxx docker compose up -d worker
```

验证协议映射不需要模型，跑 `cd agent && npm test` 即可（20 个用例，不触网）。
