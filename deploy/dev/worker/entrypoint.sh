#!/usr/bin/env bash
# worker 容器入口：准备目录权限后以前台方式启动 Worker Agent
set -euo pipefail

mkdir -p /srv/xiaoli/users /srv/xiaoli/shared/skills /srv/xiaoli/shared/templates /srv/xiaoli/run
chmod 0755 /srv/xiaoli /srv/xiaoli/users /srv/xiaoli/shared 2>/dev/null || true
chmod 1777 /srv/xiaoli/run 2>/dev/null || true

# 源码目录是只读挂载，node_modules 单独用命名卷占位；
# 卷首次创建是空的，这里从镜像预装的依赖拷一份进去
if [ "$(id -u)" = "0" ]; then
  if [ -d /opt/xiaoli/app-src ]; then
    ln -sfn /opt/xiaoli/app-src /opt/xiaoli/app
    mkdir -p /opt/xiaoli/app-src/node_modules
    chown -R xiaoli:xiaoli /opt/xiaoli/app-src/node_modules 2>/dev/null || true
    # 命名卷是空的，从镜像里的预装依赖拷一份过来
    if [ ! -d /opt/xiaoli/app-src/node_modules/fastify ]; then
      cp -a /opt/xiaoli/app-deps/node_modules/. /opt/xiaoli/app-src/node_modules/
      chown -R xiaoli:xiaoli /opt/xiaoli/app-src/node_modules
    fi
  fi

  # 容器重建会丢失 /etc/passwd 中手工创建的 xiaoli-u-* 账号；
  # 这里按 /srv/xiaoli/users 下的持久化目录自动恢复，确保 sudo -u 可用
  if [ -d /srv/xiaoli/users ]; then
    # 第一遍：优先复用目录原本的非系统 UID，避免自动分配抢占其他目录的 UID
    for dir in /srv/xiaoli/users/*; do
      [ -d "$dir" ] || continue
      base="$(basename "$dir")"
      suffix="$(printf '%s' "$base" | tr -d '-' | cut -c1-8 | tr '[:upper:]' '[:lower:]')"
      case "$suffix" in
        [a-z0-9][a-z0-9][a-z0-9][a-z0-9][a-z0-9][a-z0-9][a-z0-9][a-z0-9]) ;;
        *) continue ;;
      esac
      os_user="xiaoli-u-$suffix"
      if id "$os_user" >/dev/null 2>&1; then
        continue
      fi
      owner_uid="$(stat -c '%u' "$dir")"
      if [ "$owner_uid" -ge 1000 ] && ! getent passwd "$owner_uid" >/dev/null 2>&1; then
        useradd -M -u "$owner_uid" -g xiaoli-workers -G xiaoli -d "$dir" -s /bin/bash "$os_user"
      fi
    done

    # 第二遍：补齐其余有效用户目录（UID < 1000 或原 UID 已被占用）
    for dir in /srv/xiaoli/users/*; do
      [ -d "$dir" ] || continue
      base="$(basename "$dir")"
      suffix="$(printf '%s' "$base" | tr -d '-' | cut -c1-8 | tr '[:upper:]' '[:lower:]')"
      case "$suffix" in
        [a-z0-9][a-z0-9][a-z0-9][a-z0-9][a-z0-9][a-z0-9][a-z0-9][a-z0-9]) ;;
        *) continue ;;
      esac
      os_user="xiaoli-u-$suffix"
      if ! id "$os_user" >/dev/null 2>&1; then
        useradd -M -g xiaoli-workers -G xiaoli -d "$dir" -s /bin/bash "$os_user"
      fi
    done
  fi
fi

export XIAOLI_WORKER_MODE=sudo
export XIAOLI_AGENT_LISTEN="0.0.0.0:7000"

# 以 xiaoli 身份运行 Agent：用 sudo -E 保留刚设置的环境变量
exec sudo -E -u xiaoli \
  bash -c 'echo "[worker] starting agent as $(id -un) ($(id -u)), groups: $(id -Gn)"; exec node /opt/xiaoli/app-src/dist/daemon.js'
