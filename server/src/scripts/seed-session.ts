import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

type ParsedOptions = {
  baseUrl: string;
  username: string;
  password: string;
  workspaceId?: string;
  sessionId?: string;
  title?: string;
  rounds: number;
  timeoutSec: number;
  delayMs: number;
};

type WorkspaceItem = {
  id: string;
  name?: string;
};

type SessionItem = {
  id: string;
  workspaceId: string;
  title: string;
};

type MessagesPage = {
  messages: Array<{ id: string; role: string }>;
  hasMore: boolean;
  nextBefore: string | null;
};

type TurnWaiter = {
  resolve: () => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
};

const HELP_TEXT = `Usage: npm --prefix server run seed-session -- [options]

Generate a multi-turn session using real LLM responses through the control plane API.

Options:
  --base-url <url>       Control plane base URL (env: BASE_URL, default: http://127.0.0.1:3000)
  --username <name>      Login username (env: USERNAME, default: admin)
  --password <pass>      Login password (env: PASSWORD, default: abc123456789)
  --workspace-id <id>    Target workspace ID (env: WORKSPACE_ID, optional)
  --session-id <id>      Reuse existing session ID (env: SESSION_ID, optional)
  --title <text>         New session title (env: SESSION_TITLE, optional)
  --rounds <n>           Number of Q&A rounds to send (env: ROUNDS, default: 50)
  --timeout-sec <sec>    Timeout per turn in seconds (env: TURN_TIMEOUT_SEC, default: 120)
  --delay-ms <ms>        Delay between turns in ms (env: DELAY_MS, default: 200)
  -h, --help             Show this help message
`;

const PROMPTS: readonly string[] = [
  "用 3 句话解释什么是 HTTP/2 的多路复用。",
  "写一个 TypeScript 防抖函数 debounce，代码控制在 15 行以内。",
  "用 Markdown 表格对比 MySQL InnoDB 和 MyISAM 的 3 个主要区别。",
  "列举 4 条 Git rebase 和 merge 的使用建议，每条一句话。",
  "解释 Redis 缓存穿透和缓存雪崩的区别，各用两句话。",
  "写一段简短 SQL，查询每个部门薪资最高的员工。",
  "简述 Vue 3 中 ref 和 reactive 的适用场景，列出 3 个要点。",
  "什么是 SSE（Server-Sent Events）？和 WebSocket 有什么区别？简短回答。",
  "写一个 10 行以内的 bash 脚本，统计当前目录下各文件扩展名数量。",
  "用 100 字以内简述 Docker 镜像分层和写时复制（CoW）的作用。",
  "排查 Node.js 进程内存泄漏通常有哪些快速步骤？列 4 点。",
  "用 Markdown 表格对比 TCP 和 UDP 在延迟、可靠性和典型场景上的差异。",
  "写一个 TypeScript 工具函数 groupBy，控制在 12 行以内。",
  "为什么数据库索引通常使用 B+ 树而不是哈希表？用 3 句话说明。",
  "解释一下 CSS Flex 布局中 justify-content 和 align-items 的区别。",
  "简述 HTTPS TLS 握手的核心目的，分 3 个要点。",
  "写一段 SQL，演示如何使用窗口函数计算最近 7 天的移动平均值（示例表即可）。",
  "列举 4 个 REST API 设计中常见的状态码及适用场景。",
  "简述 JavaScript 事件循环中微任务和宏任务的执行顺序，3 句话以内。",
  "写一个 12 行以内的 TypeScript 重试函数 retry，支持最大次数和固定延迟。",
  "用 Markdown 表格对比 Cookie、localStorage 和 sessionStorage 的 3 个关键特征。",
  "在 Kubernetes 中 Pod 的 Liveness Probe 和 Readiness Probe 有什么区别？",
  "给出 4 条编写可维护 TypeScript 类型定义的实用建议。",
  "解释什么是幂等性，以及 POST 请求通常如何实现幂等？",
  "写一个简短的 jq 或 bash 示例，从 JSONL 文件中统计总行数并查看最后一条的 id。",
  "简述 Linux 中软链接和硬链接的区别，列 3 点。",
  "什么是 CORS 预检请求（OPTIONS）？什么情况下会触发？",
  "写一段简短的 TypeScript 代码，用 AbortController 给 fetch 加上超时取消。",
  "用 Markdown 表格对比乐观锁和悲观锁的适用场景与优缺点。",
  "总结 4 条前端实现向上滚动加载历史消息时保持滚动位置不跳动的要点。",
];

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid positive integer for ${name}: ${raw}`);
  }
  return value;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid non-negative integer for ${name}: ${raw}`);
  }
  return value;
}

function readOptions(): ParsedOptions | null {
  const { values } = parseArgs({
    options: {
      "base-url": { type: "string" },
      username: { type: "string" },
      password: { type: "string" },
      "workspace-id": { type: "string" },
      "session-id": { type: "string" },
      title: { type: "string" },
      rounds: { type: "string" },
      "timeout-sec": { type: "string" },
      "delay-ms": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    console.log(HELP_TEXT);
    return null;
  }

  const baseUrlRaw = values["base-url"] ?? process.env.BASE_URL ?? "http://127.0.0.1:3000";
  const baseUrl = baseUrlRaw.replace(/\/+$/, "");

  return {
    baseUrl,
    username: values.username ?? process.env.USERNAME ?? "admin",
    password: values.password ?? process.env.PASSWORD ?? "abc123456789",
    workspaceId: values["workspace-id"] ?? process.env.WORKSPACE_ID,
    sessionId: values["session-id"] ?? process.env.SESSION_ID,
    title: values.title ?? process.env.SESSION_TITLE,
    rounds: parsePositiveInt(values.rounds ?? process.env.ROUNDS, 50, "rounds"),
    timeoutSec: parsePositiveInt(values["timeout-sec"] ?? process.env.TURN_TIMEOUT_SEC, 120, "timeout-sec"),
    delayMs: parseNonNegativeInt(values["delay-ms"] ?? process.env.DELAY_MS, 200, "delay-ms"),
  };
}

class CookieJar {
  private readonly cookies = new Map<string, string>();

  updateFromResponse(response: Response): void {
    const setCookies = response.headers.getSetCookie();
    for (const raw of setCookies) {
      const pair = raw.split(";", 1)[0];
      if (!pair) {
        continue;
      }
      const eqIdx = pair.indexOf("=");
      if (eqIdx <= 0) {
        continue;
      }
      const name = pair.slice(0, eqIdx).trim();
      const value = pair.slice(eqIdx + 1).trim();
      if (!value) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  toHeader(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseSseBlock(block: string): { event: string; id?: string; data: string } | null {
  let event = "message";
  let id: string | undefined;
  const dataLines: string[] = [];

  for (const line of block.split("\n")) {
    if (!line || line.startsWith(":")) {
      continue;
    }
    const colonIdx = line.indexOf(":");
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    const rawValue = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
    const value = rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue;

    if (field === "event") {
      event = value;
    } else if (field === "id") {
      id = value;
    } else if (field === "data") {
      dataLines.push(value);
    }
  }

  if (dataLines.length === 0 && event === "message") {
    return null;
  }

  return { event, id, data: dataLines.join("\n") };
}

function extractErrorMessage(rawData: string): string {
  try {
    const parsed = JSON.parse(rawData) as Record<string, unknown>;
    const payload = parsed.payload;
    if (payload && typeof payload === "object") {
      const msg = (payload as Record<string, unknown>).message;
      if (typeof msg === "string" && msg.trim()) {
        return msg;
      }
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message;
    }
  } catch {
    // fall through to raw data
  }
  return rawData || "unknown SSE error";
}

function isInterruptedStatus(rawData: string): boolean {
  try {
    const parsed = JSON.parse(rawData) as Record<string, unknown>;
    if (parsed.state === "interrupted") {
      return true;
    }
    const payload = parsed.payload;
    if (payload && typeof payload === "object" && (payload as Record<string, unknown>).state === "interrupted") {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

class ApiClient {
  private readonly baseUrl: string;
  private readonly jar = new CookieJar();
  private refreshPromise: Promise<boolean> | null = null;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  cookieHeader(): string {
    return this.jar.toHeader();
  }

  async login(username: string, password: string): Promise<void> {
    const res = await fetch(`${this.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    this.jar.updateFromResponse(res);
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Login failed (HTTP ${res.status}): ${body}`);
    }
  }

  private async tryRefresh(): Promise<boolean> {
    if (!this.refreshPromise) {
      this.refreshPromise = (async () => {
        try {
          const cookie = this.jar.toHeader();
          const res = await fetch(`${this.baseUrl}/api/auth/refresh`, {
            method: "POST",
            headers: cookie ? { Cookie: cookie } : {},
          });
          this.jar.updateFromResponse(res);
          return res.ok;
        } catch {
          return false;
        } finally {
          this.refreshPromise = null;
        }
      })();
    }
    return this.refreshPromise;
  }

  async requestJson<T>(path: string, init: RequestInit = {}, allowRefresh = true): Promise<T> {
    const headers = new Headers(init.headers);
    const cookie = this.jar.toHeader();
    if (cookie) {
      headers.set("Cookie", cookie);
    }
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });
    this.jar.updateFromResponse(res);

    if (res.status === 401 && allowRefresh) {
      const refreshed = await this.tryRefresh();
      if (refreshed) {
        return this.requestJson<T>(path, init, false);
      }
    }

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`${init.method ?? "GET"} ${path} failed (HTTP ${res.status}): ${body}`);
    }

    return (await res.json()) as T;
  }

  async openSseStream(path: string, signal: AbortSignal): Promise<Response> {
    const cookie = this.jar.toHeader();
    const res = await fetch(`${this.baseUrl}${path}`, {
      headers: {
        Accept: "text/event-stream",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      signal,
    });
    this.jar.updateFromResponse(res);

    if (res.status === 401) {
      const refreshed = await this.tryRefresh();
      if (refreshed) {
        const nextCookie = this.jar.toHeader();
        const retry = await fetch(`${this.baseUrl}${path}`, {
          headers: {
            Accept: "text/event-stream",
            ...(nextCookie ? { Cookie: nextCookie } : {}),
          },
          signal,
        });
        this.jar.updateFromResponse(retry);
        if (!retry.ok || !retry.body) {
          throw new Error(`SSE ${path} failed (HTTP ${retry.status}): ${await retry.text()}`);
        }
        return retry;
      }
    }

    if (!res.ok || !res.body) {
      throw new Error(`SSE ${path} failed (HTTP ${res.status}): ${await res.text()}`);
    }

    return res;
  }
}

async function resolveWorkspaceId(client: ApiClient, requestedId?: string): Promise<string> {
  if (requestedId) {
    return requestedId;
  }

  const list = await client.requestJson<{ workspaces: WorkspaceItem[] }>("/api/workspaces");
  const first = list.workspaces[0];
  if (first) {
    return first.id;
  }

  const created = await client.requestJson<{ workspace: WorkspaceItem }>("/api/workspaces", {
    method: "POST",
    body: JSON.stringify({
      name: "dev-seed",
      description: "Auto-created by seed-session script",
    }),
  });
  return created.workspace.id;
}

async function resolveSession(
  client: ApiClient,
  options: ParsedOptions,
  workspaceId: string,
): Promise<SessionItem> {
  if (options.sessionId) {
    const detail = await client.requestJson<{ session: SessionItem }>(
      `/api/sessions/${encodeURIComponent(options.sessionId)}`,
    );
    return detail.session;
  }

  const title = options.title?.trim() || `真实分页测试（${options.rounds * 2}条）`;
  const created = await client.requestJson<{ session: SessionItem }>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/sessions`,
    {
      method: "POST",
      body: JSON.stringify({ title }),
    },
  );
  return created.session;
}

async function main(): Promise<void> {
  const options = readOptions();
  if (!options) {
    return;
  }

  const client = new ApiClient(options.baseUrl);
  console.log(`[seed-session] logging in to ${options.baseUrl} as ${options.username}...`);
  await client.login(options.username, options.password);

  let workspaceId = await resolveWorkspaceId(client, options.workspaceId);
  const session = await resolveSession(client, options, workspaceId);
  workspaceId = session.workspaceId;

  console.log(`[seed-session] target workspace=${workspaceId}, session=${session.id} ("${session.title}")`);

  const ac = new AbortController();
  const sseRes = await client.openSseStream(`/api/sessions/${encodeURIComponent(session.id)}/events`, ac.signal);
  const body = sseRes.body;
  if (!body) {
    throw new Error("SSE response body is empty");
  }

  const state: {
    activeWaiter: TurnWaiter | null;
    snapshotResolve: (() => void) | null;
    snapshotReject: ((err: Error) => void) | null;
    snapshotSeen: boolean;
  } = {
    activeWaiter: null,
    snapshotResolve: null,
    snapshotReject: null,
    snapshotSeen: false,
  };

  const snapshotPromise = new Promise<void>((resolve, reject) => {
    state.snapshotResolve = resolve;
    state.snapshotReject = reject;
  });

  const snapshotTimer = setTimeout(() => {
    if (!state.snapshotSeen && state.snapshotReject) {
      state.snapshotReject(new Error("Timed out waiting for initial SSE snapshot (15s)"));
      state.snapshotReject = null;
      state.snapshotResolve = null;
    }
  }, 15_000);

  const failPending = (err: Error): void => {
    if (!state.snapshotSeen && state.snapshotReject) {
      clearTimeout(snapshotTimer);
      state.snapshotReject(err);
      state.snapshotReject = null;
      state.snapshotResolve = null;
    }
    if (state.activeWaiter) {
      clearTimeout(state.activeWaiter.timer);
      const waiter = state.activeWaiter;
      state.activeWaiter = null;
      waiter.reject(err);
    }
  };

  const readerLoop = (async () => {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          if (!ac.signal.aborted) {
            failPending(new Error("SSE stream closed unexpectedly"));
          }
          break;
        }
        buffer += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n");
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() ?? "";

        for (const block of blocks) {
          const ev = parseSseBlock(block);
          if (!ev) {
            continue;
          }
          if (ev.event === "snapshot" && !state.snapshotSeen) {
            state.snapshotSeen = true;
            clearTimeout(snapshotTimer);
            state.snapshotResolve?.();
            state.snapshotResolve = null;
            state.snapshotReject = null;
            continue;
          }
          if (ev.event === "done" && state.activeWaiter) {
            clearTimeout(state.activeWaiter.timer);
            const waiter = state.activeWaiter;
            state.activeWaiter = null;
            waiter.resolve();
            continue;
          }
          if (ev.event === "error" && state.activeWaiter) {
            clearTimeout(state.activeWaiter.timer);
            const waiter = state.activeWaiter;
            state.activeWaiter = null;
            waiter.reject(new Error(`Assistant error: ${extractErrorMessage(ev.data)}`));
            continue;
          }
          if (ev.event === "status" && state.activeWaiter && isInterruptedStatus(ev.data)) {
            clearTimeout(state.activeWaiter.timer);
            const waiter = state.activeWaiter;
            state.activeWaiter = null;
            waiter.reject(new Error("Session worker interrupted while generating response"));
          }
        }
      }
    } catch (err) {
      if (!ac.signal.aborted) {
        failPending(err instanceof Error ? err : new Error(String(err)));
      }
    } finally {
      reader.releaseLock();
    }
  })();

  try {
    await snapshotPromise;
    console.log(`[seed-session] SSE connected, starting ${options.rounds} rounds...`);

    const totalStart = Date.now();
    for (let i = 1; i <= options.rounds; i++) {
      const prompt = PROMPTS[(i - 1) % PROMPTS.length] ?? PROMPTS[0]!;
      const text = `[第${i}/${options.rounds}轮] ${prompt}`;
      const roundStart = Date.now();

      const turnPromise = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          state.activeWaiter = null;
          reject(new Error(`Round ${i}/${options.rounds} timed out after ${options.timeoutSec}s`));
        }, options.timeoutSec * 1000);
        state.activeWaiter = { resolve, reject, timer };
      });

      await client.requestJson(`/api/sessions/${encodeURIComponent(session.id)}/messages`, {
        method: "POST",
        body: JSON.stringify({
          text,
          clientMessageId: randomUUID(),
        }),
      });

      await turnPromise;
      const elapsedSec = ((Date.now() - roundStart) / 1000).toFixed(1);
      console.log(`[seed-session] round ${i}/${options.rounds} done (${elapsedSec}s)`);

      if (i < options.rounds && options.delayMs > 0) {
        await sleep(options.delayMs);
      }
    }

    const totalSec = ((Date.now() - totalStart) / 1000).toFixed(1);
    console.log(`[seed-session] all ${options.rounds} rounds completed in ${totalSec}s`);
  } finally {
    clearTimeout(snapshotTimer);
    if (state.activeWaiter) {
      clearTimeout(state.activeWaiter.timer);
      state.activeWaiter = null;
    }
    ac.abort();
    await readerLoop.catch(() => undefined);
  }

  const page1 = await client.requestJson<MessagesPage>(
    `/api/sessions/${encodeURIComponent(session.id)}/messages?limit=50`,
  );
  console.log(
    `[seed-session] verify page1 limit=50 -> count=${page1.messages.length}, hasMore=${page1.hasMore}, nextBefore=${page1.nextBefore ?? "null"}`,
  );
  if (page1.hasMore && page1.nextBefore) {
    const page2 = await client.requestJson<MessagesPage>(
      `/api/sessions/${encodeURIComponent(session.id)}/messages?limit=50&before=${encodeURIComponent(page1.nextBefore)}`,
    );
    console.log(
      `[seed-session] verify page2 limit=50&before=${page1.nextBefore} -> count=${page2.messages.length}, hasMore=${page2.hasMore}, nextBefore=${page2.nextBefore ?? "null"}`,
    );
  }
  console.log(`[seed-session] ready: workspaceId=${workspaceId}, sessionId=${session.id}`);
}

main().catch((err) => {
  console.error("[seed-session] failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
