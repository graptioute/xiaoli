// provision 转发：Worker Agent 是 root 操作的唯一入口
// 对应 docs/design.md §5.3
import { spawn } from "node:child_process";

/** provision 支持的操作，其它一律拒绝 */
export type ProvisionOp = "create-user" | "ensure-workspace" | "chown-tree" | "remove-user";

const ALLOWED: ReadonlySet<string> = new Set<ProvisionOp>(["create-user", "ensure-workspace", "chown-tree", "remove-user"]);

/** provision 执行结果 */
export type ProvisionResult = { code: number; stdout: string; stderr: string };

/** 以 root 调用固定的 provision 脚本，参数走 stdin 的 JSON，不经 shell */
export function runProvision(payload: Record<string, unknown>): Promise<ProvisionResult> {
  const op = payload.op;
  if (typeof op !== "string" || !ALLOWED.has(op)) {
    return Promise.reject(new Error(`unsupported provision op: ${String(op)}`));
  }

  return new Promise((resolvePromise, reject) => {
    const child = spawn("/usr/bin/sudo", ["-n", "/opt/xiaoli/bin/provision"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" },
    });

    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));

    child.on("error", reject);
    child.on("close", (code) => {
      resolvePromise({
        code: code ?? -1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });

    child.stdin.end(JSON.stringify(payload));
  });
}
