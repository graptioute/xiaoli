# 本地开发用的 worker 服务器容器
#
# 模拟一台装了 xiaoli 的 worker 服务器：
#   - xiaoli 用户/组，运行 Worker Agent
#   - xiaoli-workers 组，sudo 目标
#   - run-worker / provision 两个 root 所有的包装脚本
#   - /srv/xiaoli 目录布局
#
# 仅供本地开发。生产环境用 deploy/worker/install.sh 直接装到 Linux 主机。

FROM node:22-bookworm

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends sudo ca-certificates && rm -rf /var/lib/apt/lists/*

# 系统账号：xiaoli 跑 Agent，xiaoli-workers 是 sudo 目标组
RUN groupadd --system xiaoli \
 && useradd --system --gid xiaoli --home-dir /srv/xiaoli --shell /usr/sbin/nologin xiaoli \
 && groupadd --system xiaoli-workers \
 && usermod -aG xiaoli-workers xiaoli

# 应用代码位置（compose 里以只读卷挂载宿主机 agent/ 源码）
WORKDIR /opt/xiaoli
COPY deploy/dev/worker/bin/ /opt/xiaoli/bin/

# worker 侧的依赖（pi SDK 等）在镜像里预装一次，之后用命名卷避免重复下载
COPY agent/package.json agent/package-lock.json /opt/xiaoli/app-deps/
RUN cd /opt/xiaoli/app-deps && npm ci --omit=dev --no-audit --no-fund \
 && mkdir -p /opt/xiaoli/app-src \
 && mv /opt/xiaoli/app-deps/node_modules /opt/xiaoli/app-src/node_modules \
 && chown -R xiaoli:xiaoli /opt/xiaoli/app-src


# 目录布局，见 docs/design.md §7
RUN mkdir -p /srv/xiaoli/users /srv/xiaoli/shared/skills /srv/xiaoli/shared/templates /srv/xiaoli/run \
 && chown -R xiaoli:xiaoli /srv/xiaoli \
 && chmod 0755 /srv/xiaoli /srv/xiaoli/users /srv/xiaoli/shared

# sudo 规则：只允许这两个脚本
COPY deploy/dev/worker/sudoers.xiaoli /etc/sudoers.d/xiaoli
RUN chmod 0440 /etc/sudoers.d/xiaoli && chown root:root /etc/sudoers.d/xiaoli && visudo -cf /etc/sudoers.d/xiaoli

# 两个包装脚本必须是 root 所有、不可被 xiaoli 或用户修改
RUN chown root:root /opt/xiaoli/bin/run-worker /opt/xiaoli/bin/provision /opt/xiaoli/bin/healthcheck \
 && chmod 0755 /opt/xiaoli/bin/run-worker /opt/xiaoli/bin/provision /opt/xiaoli/bin/healthcheck

COPY deploy/dev/worker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/entrypoint.sh

EXPOSE 7000
# 以 root 启动 entrypoint 修正卷属主，再由 entrypoint 降到 xiaoli 运行 Agent
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
