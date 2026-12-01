// 只读文件访问：文件面板的数据都由 Worker Agent 提供
// 对应 docs/design.md §13.4 与 §16 路径穿越控制
import { open, readdir, realpath, stat } from "node:fs/promises";
import { basename, resolve, sep } from "node:path";
import { PathError, userPath } from "./paths.ts";

/** 文本预览上限；超过只允许下载 */
export const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;

/** 一个目录项 */
export type FileEntry = { name: string; kind: "file" | "dir"; size: number };

/** 文本预览结果 */
export type FileContent = { path: string; size: number; truncated: boolean; text: string };

/** 解析真实路径并校验仍落在用户根目录内，防止符号链接逃逸 */
async function realUserPath(usersRoot: string, userId: string, relative: string): Promise<string> {
  const target = userPath(usersRoot, userId, relative);
  let resolved: string;
  try {
    resolved = await realpath(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new PathError(`no such file: ${relative}`);
    }
    throw error;
  }
  const userRoot = resolve(usersRoot, userId);
  if (resolved !== userRoot && !resolved.startsWith(userRoot + sep)) {
    throw new PathError("symlink escapes the user root");
  }
  return resolved;
}

/** 列目录；默认隐藏点文件 */
export async function listDir(
  usersRoot: string,
  userId: string,
  relative: string,
  includeHidden: boolean,
): Promise<FileEntry[]> {
  const dir = await realUserPath(usersRoot, userId, relative);
  const entries = await readdir(dir, { withFileTypes: true });

  const visible = includeHidden ? entries : entries.filter((entry) => !entry.name.startsWith("."));
  const result: FileEntry[] = [];
  for (const entry of visible) {
    const full = resolve(dir, entry.name);
    const info = entry.isSymbolicLink() ? null : await stat(full);
    result.push({
      name: basename(full),
      kind: entry.isDirectory() ? "dir" : "file",
      size: info?.size ?? 0,
    });
  }
  return result;
}

/** 读文本预览；超过上限时截断并标记 */
export async function readTextFile(
  usersRoot: string,
  userId: string,
  relative: string,
): Promise<FileContent> {
  const file = await realUserPath(usersRoot, userId, relative);
  const info = await stat(file);
  if (!info.isFile()) {
    throw new PathError("not a regular file");
  }

  const budget = Math.min(info.size, MAX_PREVIEW_BYTES);
  const buffer = Buffer.alloc(budget);
  const handle = await open(file, "r");
  try {
    await handle.read(buffer, 0, budget, 0);
  } finally {
    await handle.close();
  }

  return {
    path: relative,
    size: info.size,
    truncated: info.size > budget,
    text: buffer.toString("utf8"),
  };
}

/** 打开下载流；路径校验与预览一致 */
export async function openDownload(
  usersRoot: string,
  userId: string,
  relative: string,
): Promise<{ handle: Awaited<ReturnType<typeof open>>; size: number }> {
  const file = await realUserPath(usersRoot, userId, relative);
  const info = await stat(file);
  if (!info.isFile()) {
    throw new PathError("not a regular file");
  }
  return { handle: await open(file, "r"), size: info.size };
}
