// 读取并解析 pi 会话 JSONL 历史消息，支持活跃分支还原与游标分页
// 对应 docs/design.md §6.2 与 §13.3
import { readFile, realpath, stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import {
  migrateSessionEntries,
  parseSessionEntries,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { PathError, resolveSessionFilePath } from "../paths.ts";
import type {
  HistoryAssistantPart,
  HistoryMessage,
  HistoryToolCallPart,
  SessionMessagesResponse,
} from "../protocol/protocol.ts";

/** 历史文件最大读取限制，防止异常超大文件撑爆 Agent 内存 */
const MAX_HISTORY_FILE_BYTES = 50 * 1024 * 1024;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const SUMMARIZE_LIMIT = 2048;

export type ReadSessionMessagesParams = {
  usersRoot: string;
  userId: string;
  workspaceId: string;
  sessionId: string;
  sessionFile?: string | null;
  limit?: number;
  before?: string;
  isLiveRunning?: boolean;
};

export type ParseHistoryOptions = {
  limit?: number;
  before?: string;
  isLiveRunning?: boolean;
};

/** 与 session-proc.ts 一致的值截断逻辑，避免超长工具参数/结果塞满前端内存 */
function summarizeValue(value: unknown, limit = SUMMARIZE_LIMIT): unknown {
  if (value === undefined || value === null) {
    return null;
  }
  let text: string;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return "[unserializable]";
  }
  return text.length > limit ? text.slice(0, limit) + "…" : text;
}

/** 从 user 或 toolResult 的 content 中提取纯文本 */
function extractTextContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const chunks: string[] = [];
  for (const block of content) {
    if (
      typeof block === "object" &&
      block !== null &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      chunks.push((block as { text: string }).text);
    }
  }
  return chunks.join("\n");
}

/** 沿着最后一条树节点的 parentId 回溯到根，返回完整活跃分支（保留 compaction 之前历史） */
function collectActiveBranch(entries: ReturnType<typeof parseSessionEntries>): SessionEntry[] {
  const treeEntries: SessionEntry[] = [];
  const byId = new Map<string, SessionEntry>();

  for (const entry of entries) {
    if (entry.type === "session") {
      continue;
    }
    treeEntries.push(entry);
    if (entry.id) {
      byId.set(entry.id, entry);
    }
  }

  const leaf = treeEntries[treeEntries.length - 1];
  if (!leaf) {
    return [];
  }

  const path: SessionEntry[] = [];
  const visited = new Set<string>();
  let current: SessionEntry | undefined = leaf;

  while (current) {
    if (visited.has(current.id)) {
      break;
    }
    visited.add(current.id);
    path.push(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }

  path.reverse();
  return path;
}

function clampLimit(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_LIMIT;
  }
  const int = Math.floor(raw);
  if (int < 1) {
    return 1;
  }
  if (int > MAX_LIMIT) {
    return MAX_LIMIT;
  }
  return int;
}

/** 把 pi JSONL 文本解析并归并为平台 HistoryMessage 分页结果 */
export function parseHistoryMessages(
  content: string,
  opts?: ParseHistoryOptions,
): SessionMessagesResponse {
  if (!content.trim()) {
    return { messages: [], has_more: false, next_before: null };
  }

  const fileEntries = parseSessionEntries(content);
  migrateSessionEntries(fileEntries);
  const path = collectActiveBranch(fileEntries);

  const messages: HistoryMessage[] = [];
  let currentAssistant: HistoryMessage | null = null;
  const toolByCallId = new Map<string, HistoryToolCallPart>();

  const ensureAssistant = (entry: SessionEntry): HistoryMessage => {
    if (!currentAssistant) {
      currentAssistant = {
        id: entry.id,
        role: "assistant",
        createdAt: entry.timestamp,
        parts: [],
      };
    }
    return currentAssistant;
  };

  const finalizeAssistant = (keepRunningTools: boolean): void => {
    if (!currentAssistant) {
      return;
    }
    const parts = currentAssistant.parts ?? [];
    if (!keepRunningTools) {
      for (const part of parts) {
        if (part.type === "tool" && part.status === "running") {
          part.status = "error";
        }
      }
    }
    if (parts.length > 0 || currentAssistant.aborted) {
      messages.push(currentAssistant);
    }
    currentAssistant = null;
    toolByCallId.clear();
  };

  for (const entry of path) {
    if (entry.type !== "message") {
      continue;
    }

    const rawMsg = entry.message as unknown as Record<string, unknown>;
    const role = rawMsg.role;

    if (role === "system") {
      continue;
    }

    if (role === "user") {
      finalizeAssistant(false);
      messages.push({
        id: entry.id,
        role: "user",
        createdAt: entry.timestamp,
        text: extractTextContent(rawMsg.content),
      });
      continue;
    }

    if (role === "assistant") {
      const assistant = ensureAssistant(entry);
      const parts = assistant.parts ?? (assistant.parts = []);
      const blocks = Array.isArray(rawMsg.content) ? rawMsg.content : [];

      for (const block of blocks) {
        if (typeof block !== "object" || block === null) {
          continue;
        }
        const b = block as Record<string, unknown>;
        if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking.length > 0) {
          const tail = parts[parts.length - 1];
          if (tail && tail.type === "thinking") {
            tail.text += b.thinking;
          } else {
            parts.push({ type: "thinking", text: b.thinking });
          }
          continue;
        }

        if (b.type === "text" && typeof b.text === "string" && b.text.length > 0) {
          const tail = parts[parts.length - 1];
          if (tail && tail.type === "text") {
            tail.text += b.text;
          } else {
            parts.push({ type: "text", text: b.text });
          }
          continue;
        }

        if (b.type === "toolCall" && typeof b.id === "string" && typeof b.name === "string") {
          const toolPart: HistoryToolCallPart = {
            type: "tool",
            callId: b.id,
            name: b.name,
            args: summarizeValue(b.arguments),
            status: "running",
            durationMs: null,
            result: null,
          };
          parts.push(toolPart);
          toolByCallId.set(b.id, toolPart);
        }
      }

      if (rawMsg.stopReason === "aborted") {
        assistant.aborted = true;
      }
      if (rawMsg.stopReason === "error") {
        const errText =
          typeof rawMsg.errorMessage === "string" && rawMsg.errorMessage.trim().length > 0
            ? rawMsg.errorMessage
            : "模型调用失败";
        const errPart: HistoryAssistantPart = { type: "error", message: errText };
        parts.push(errPart);
      }
      continue;
    }

    if (role === "toolResult") {
      const assistant = ensureAssistant(entry);
      const parts = assistant.parts ?? (assistant.parts = []);
      const toolCallId = typeof rawMsg.toolCallId === "string" ? rawMsg.toolCallId : "";
      const toolName = typeof rawMsg.toolName === "string" ? rawMsg.toolName : "tool";
      const isError = Boolean(rawMsg.isError);
      const rawText = extractTextContent(rawMsg.content);
      const summarized = rawText.length > 0 ? summarizeValue(rawText) : null;

      const existing = toolCallId ? toolByCallId.get(toolCallId) : undefined;
      if (existing) {
        existing.status = isError ? "error" : "done";
        existing.result = summarized;
      } else {
        parts.push({
          type: "tool",
          callId: toolCallId || entry.id,
          name: toolName,
          args: null,
          status: isError ? "error" : "done",
          durationMs: null,
          result: summarized,
        });
      }
    }
  }

  finalizeAssistant(Boolean(opts?.isLiveRunning));

  const limit = clampLimit(opts?.limit);
  let endIdx = messages.length;
  if (opts?.before) {
    const idx = messages.findIndex((m) => m.id === opts.before);
    if (idx === -1) {
      return { messages: [], has_more: false, next_before: null };
    }
    endIdx = idx;
  }

  const startIdx = Math.max(0, endIdx - limit);
  const page = messages.slice(startIdx, endIdx);
  const hasMore = startIdx > 0;
  const first = page[0];
  const nextBefore = hasMore && first ? first.id : null;

  return {
    messages: page,
    has_more: hasMore,
    next_before: nextBefore,
  };
}

/** 读取用户 sessions 目录下的会话 JSONL 并解析分页返回 */
export async function readSessionMessages(
  params: ReadSessionMessagesParams,
): Promise<SessionMessagesResponse> {
  const { absolute } = resolveSessionFilePath(
    params.usersRoot,
    params.userId,
    params.workspaceId,
    params.sessionId,
    params.sessionFile,
  );

  let resolved: string;
  try {
    resolved = await realpath(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { messages: [], has_more: false, next_before: null };
    }
    throw error;
  }

  const sessionsRoot = resolve(params.usersRoot, params.userId, "sessions");
  let sessionsRootReal: string;
  try {
    sessionsRootReal = await realpath(sessionsRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new PathError("symlink escapes the sessions directory");
    }
    throw error;
  }

  if (!resolved.startsWith(sessionsRootReal + sep)) {
    throw new PathError("symlink escapes the sessions directory");
  }

  const info = await stat(resolved);
  if (!info.isFile()) {
    throw new PathError("not a regular file");
  }
  if (info.size > MAX_HISTORY_FILE_BYTES) {
    throw new Error(`session history file exceeds ${MAX_HISTORY_FILE_BYTES} bytes`);
  }

  const content = await readFile(resolved, "utf8");
  return parseHistoryMessages(content, {
    limit: params.limit,
    before: params.before,
    isLiveRunning: params.isLiveRunning,
  });
}
