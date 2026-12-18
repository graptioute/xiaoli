// 用户路径解析与校验：所有来自控制面的 user_id 都必须在这里过一遍
// 对应 docs/design.md §16 路径穿越控制
import { isAbsolute, join, normalize, resolve, sep } from "node:path";

/** 把 user_id 转成系统账号名，形如 xiaoli-u-7f3a1c2e */
export function osUser(userId: string): string {
  const suffix = userId.replace(/-/g, "").slice(0, 8).toLowerCase();
  if (!/^[a-z0-9]{8}$/.test(suffix)) {
    throw new PathError(`invalid user id: ${userId}`);
  }
  return `xiaoli-u-${suffix}`;
}

/** 路径校验失败，调用方应返回 400 */
export class PathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathError";
  }
}

/**
 * 解析某个用户下的路径，并保证结果仍在该用户的根目录内。
 * 先规范化再比较前缀，符号链接由调用方在真实路径上二次校验（见 file-service）。
 */
export function userPath(usersRoot: string, userId: string, relative: string): string {
  if (isAbsolute(relative)) {
    throw new PathError("absolute paths are not allowed");
  }
  const root = resolve(join(usersRoot, userId));
  const target = resolve(normalize(join(root, relative)));
  if (target !== root && !target.startsWith(root + sep)) {
    throw new PathError("path escapes the user root");
  }
  return target;
}

/** 校验 user_id 段只包含安全字符 */
export function assertUserId(userId: string): void {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(userId)) {
    throw new PathError(`invalid user id: ${userId}`);
  }
}

/** 校验 workspace_id / session_id 等路径段只包含安全字符 */
export function assertSafeSegment(value: string, label: string): void {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    throw new PathError(`invalid ${label}: ${value}`);
  }
}

/**
 * 解析并校验会话 JSONL 路径，严格限制在 `<usersRoot>/<userId>/sessions/` 内。
 * 缺省时使用规范路径 `sessions/<workspaceId>/<sessionId>.jsonl`。
 */
export function resolveSessionFilePath(
  usersRoot: string,
  userId: string,
  workspaceId: string,
  sessionId: string,
  sessionFile?: string | null,
): { relative: string; absolute: string, sessionsRoot: string } {
  assertUserId(userId);
  assertSafeSegment(workspaceId, "workspace id");
  assertSafeSegment(sessionId, "session id");

  const trimmed = sessionFile?.trim();
  const relative = trimmed && trimmed.length > 0 ? trimmed : `sessions/${workspaceId}/${sessionId}.jsonl`;
  if (!relative.endsWith(".jsonl")) {
    throw new PathError("session file must end with .jsonl");
  }

  const absolute = userPath(usersRoot, userId, relative);
  const sessionsRoot = resolve(usersRoot, userId, "sessions");
  if (!absolute.startsWith(sessionsRoot + sep)) {
    throw new PathError("session file escapes the sessions directory");
  }

  return { relative, absolute, sessionsRoot };
}
