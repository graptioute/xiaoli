// 会话进程入口：把 pi SDK 包成平台事件流
//
// 对应 docs/design.md §8.4。本版只处理文本：
//   - 不含 MCP、skills 过滤、工具策略（后续版本补）
//   - 只接 prompt / abort / shutdown 三种指令
//
// 生命周期：
//   stdin 收到 init  → 创建 AgentSession → 订阅事件 → 回 ready
//   收到 prompt      → 调 session.prompt() → 事件经 stdout 回传
//   收到 shutdown    → dispose 后退出

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  createAgentSession,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionEvent,
} from "@earendil-works/pi-coding-agent";
import { encodeFrame, readFrames } from "../protocol/frames.ts";
import type { DownFrame, UpFrame } from "../protocol/frames.ts";

/** init 帧里携带的配置，字段对应 docs/design.md §8.3.2 */
type InitConfig = {
  cwd: string;
  agent_dir: string;
  session_dir: string;
  session_file: string | null;
  /** 模型 provider id；缺省时用 settings 里的默认模型 */
  provider?: string;
  /** 模型 id；缺省时用 settings 里的默认模型 */
  model?: string;
  /** 协议类型，如 anthropic-messages / openai-completions */
  api?: string;
  /** 可选自定义 API 地址 */
  base_url?: string;
  /** 思考级别 */
  thinking_level?: "minimal" | "low" | "medium" | "high" | "max";
  /** 模型密钥；只在内存里，不落盘 */
  api_key?: string;
};

/** 写一行上行帧到 stdout */
function send(frame: UpFrame): void {
  process.stdout.write(encodeFrame(frame));
}

/** 把 pi 的事件翻译成平台事件 */
function mapEvent(event: AgentSessionEvent): { kind: string; payload: unknown } | null {
  switch (event.type) {
    case "agent_start":
      return { kind: "status", payload: { state: "running" } };

    case "agent_settled":
      return { kind: "done", payload: { aborted: event.aborted } };

    case "message_update": {
      const inner = event.assistantMessageEvent;
      if (inner.type === "text_delta") {
        return { kind: "assistant_delta", payload: { text: inner.delta } };
      }
      if (inner.type === "thinking_delta") {
        return { kind: "thinking_delta", payload: { text: inner.delta } };
      }
      return null;
    }

    case "tool_execution_start":
      return {
        kind: "tool_start",
        payload: { call_id: event.toolCallId, name: event.toolName, args: summarize(event.args) },
      };

    case "tool_execution_update":
      return {
        kind: "tool_update",
        payload: { call_id: event.toolCallId, name: event.toolName },
      };

    case "tool_execution_end":
      return {
        kind: "tool_end",
        payload: {
          call_id: event.toolCallId,
          name: event.toolName,
          is_error: event.isError,
          duration_ms: event.durationMs ?? null,
          result: summarize(event.result),
        },
      };

    case "queue_update":
      return { kind: "queue", payload: { steering: event.steering, follow_up: event.followUp } };

    default:
      return null;
  }
}

/** 把工具参数或结果截断成可传输的摘要，避免把大输出塞进事件流 */
function summarize(value: unknown, limit = 2048): unknown {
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

/** 初始化 pi 会话 */
async function createSession(config: InitConfig): Promise<{ session: AgentSession; sessionManager: SessionManager }> {
  mkdirSync(config.cwd, { recursive: true });
  mkdirSync(config.session_dir, { recursive: true });

  const settingsManager = SettingsManager.create(config.cwd, config.agent_dir);
  const modelRuntime = await ModelRuntime.create({
    authPath: join(config.agent_dir, "auth.json"),
    modelsPath: join(config.agent_dir, "models.json"),
  });

  let selectedModel =
    config.provider && config.model
      ? modelRuntime.getModel(config.provider, config.model)
      : undefined;

  if (config.provider && config.model && (!selectedModel || config.base_url || (config.api && selectedModel.api !== config.api))) {
    const effectiveApi = config.api ?? selectedModel?.api ?? "openai-completions";
    const effectiveBaseUrl =
      config.base_url ??
      selectedModel?.baseUrl ??
      (config.provider === "deepseek" ? "https://api.deepseek.com" : undefined);

    if (!selectedModel || (config.api && selectedModel.api !== config.api)) {
      const isReasoning =
        selectedModel?.reasoning ?? (config.model.includes("reasoner") || config.model.includes("r1"));
      modelRuntime.registerProvider(config.provider, {
        baseUrl: effectiveBaseUrl,
        api: effectiveApi,
        models: [
          {
            id: config.model,
            name: selectedModel?.name ?? config.model,
            api: effectiveApi,
            reasoning: isReasoning,
            input: [...(selectedModel?.input ?? ["text"])],
            cost: selectedModel?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: selectedModel?.contextWindow ?? 128_000,
            maxTokens: selectedModel?.maxTokens ?? 8192,
            ...(effectiveApi === "openai-completions"
              ? {
                  compat: {
                    supportsStore: false,
                    maxTokensField: "max_tokens",
                    thinkingFormat: "deepseek",
                    requiresReasoningContentOnAssistantMessages: isReasoning,
                  },
                }
              : {}),
          },
        ],
      });
    } else if (config.base_url) {
      modelRuntime.registerProvider(config.provider, { baseUrl: effectiveBaseUrl });
    }
    selectedModel = modelRuntime.getModel(config.provider, config.model);
  }

  // 运行时密钥优先于磁盘上的 auth.json，且只存在内存
  if (config.api_key && config.provider) {
    await modelRuntime.setRuntimeApiKey(config.provider, config.api_key);
  }

  const sessionManager =
    config.session_file && config.session_file.trim().length > 0
      ? SessionManager.open(config.session_file, config.session_dir, config.cwd)
      : SessionManager.create(config.cwd, config.session_dir);

  const { session } = await createAgentSession({
    cwd: config.cwd,
    agentDir: config.agent_dir,
    modelRuntime,
    model: selectedModel,
    sessionManager,
    settingsManager,
    thinkingLevel: config.thinking_level,
    // 本版只开放读、写、bash、edit 四个内置工具，MCP 后续版本再加
    tools: ["read", "bash", "edit", "write"],
  });

  return { session, sessionManager };
}

let session: AgentSession | null = null;
let seq = 1;

/** 当前正在跑的那次 prompt，用于 abort 时对齐 */
let inflight: Promise<void> | null = null;

for await (const frame of readFrames<DownFrame>(process.stdin)) {
  if (frame.type === "init") {
    const config = frame.config as unknown as InitConfig;
    try {
      const created = await createSession(config);
      session = created.session;
      session.subscribe((event) => {
        const mapped = mapEvent(event);
        if (!mapped) {
          return;
        }
        send({ type: "event", kind: mapped.kind, seq: seq++, payload: mapped.payload });
      });

      send({
        type: "ready",
        pid: process.pid,
        pi_version: process.env.npm_package_version ?? "unknown",
        session_file: created.sessionManager.getSessionFile() ?? config.session_file ?? "",
        pi_session_id: created.sessionManager.getSessionId(),
      });

      // init 自身也要回一个 result，控制面的 ensure_session 靠它判断成功
      send({ type: "result", req_id: "init", ok: true });
    } catch (error) {
      send({ type: "result", req_id: "init", ok: false, error: (error as Error).message });
      process.exit(1);
    }
    continue;
  }

  if (frame.type === "prompt") {
    if (!session) {
      send({ type: "result", req_id: frame.req_id, ok: false, error: "session not initialized" });
      continue;
    }

    const behavior = frame.behavior === "steer" ? "steer" : frame.behavior === "follow_up" ? "followUp" : undefined;
    inflight = session
      .prompt(frame.text, { streamingBehavior: behavior })
      .then(() => {
        send({ type: "result", req_id: frame.req_id, ok: true });
      })
      .catch((error: Error) => {
        send({ type: "event", kind: "error", seq: seq++, payload: { message: error.message, retryable: false } });
        send({ type: "result", req_id: frame.req_id, ok: false, error: error.message });
      })
      .finally(() => {
        inflight = null;
      });
    continue;
  }

  if (frame.type === "abort") {
    if (!session) {
      send({ type: "result", req_id: frame.req_id, ok: false, error: "session not initialized" });
      continue;
    }
    await session.abort().catch(() => undefined);
    send({ type: "result", req_id: frame.req_id, ok: true });
    continue;
  }

  if (frame.type === "shutdown") {
    // 等当前这轮结束，避免 dispose 打断已产生的副作用
    await inflight?.catch(() => undefined);
    session?.dispose();
    send({ type: "result", req_id: frame.req_id, ok: true });
    process.exit(0);
  }

  // set_model / compact 本版不支持，明确拒绝而不是静默忽略
  send({ type: "result", req_id: "unknown", ok: false, error: `unsupported frame: ${frame.type}` });
}
