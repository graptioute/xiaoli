// 平台帧类型：控制面 ↔ Worker Agent 的 REST 指令与 WS 事件流
// 与 server/src/worker/protocol.ts 字段一一对应；两边各自实现，靠集成测试守。

/** 控制面下发的事件序号，会话内单调递增 */
export type Seq = number;

/** 会话进程状态，对应 docs/design.md §6.3 */
export type SessionState = "idle" | "running" | "stopping" | "failed";

/** 归一化后的事件种类，对应 docs/design.md §8.3.4 */
export type EventKind =
  | "status"
  | "assistant_delta"
  | "thinking_delta"
  | "tool_start"
  | "tool_update"
  | "tool_end"
  | "usage"
  | "title"
  | "queue"
  | "error"
  | "done";

/** 上行事件流的两类帧：会话事件与连接级控制信息 */
export type Upstream =
  | { type: "event"; session_id: string; seq: Seq; kind: EventKind; payload: unknown }
  | { type: "worker_exited"; session_id: string; pid: number; exit_code: number | null; signal: string | null }
  | { type: "heartbeat"; at: string; sessions: number; load: LoadSummary }
  | { type: "snapshot"; at: string; sessions: SessionSummary[] };

/** 心跳与 snapshot 里携带的本机负载，用于控制面调度和告警 */
export type LoadSummary = {
  sessions: number;
  max_sessions: number;
  load1: number;
  free_bytes: number;
};

/** 单个会话进程的对外摘要 */
export type SessionSummary = {
  session_id: string;
  user_id: string;
  pid: number;
  state: SessionState;
  started_at: string;
  last_seen_at: string;
};

/** 下行 REST 指令的响应，req_id 由控制面生成，用于对应请求 */
export type Result = { ok: true; req_id: string } | { ok: false; req_id: string; error: string };

/** POST /sessions 的请求体，等价于旧协议的 ensure_session 帧 */
export type EnsureSessionBody = {
  req_id: string;
  session_id: string;
  user_id: string;
  workspace_id: string;
  provider?: string;
  model?: string;
  api?: string;
  base_url?: string;
  api_key?: string;
  thinking_level?: "minimal" | "low" | "medium" | "high" | "max";
};

/** POST /sessions/:id/messages 的请求体，等价于旧协议的 prompt 帧 */
export type PromptBody = {
  req_id: string;
  text: string;
  behavior?: "new" | "steer" | "follow_up";
  client_message_id?: string;
};
