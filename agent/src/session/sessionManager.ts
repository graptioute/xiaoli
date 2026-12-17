// 会话进程池：启动、去重、上限、回收
// 对应 docs/design.md §8.1 与 §8.2
import { EventEmitter } from "node:events";
import { loadavg } from "node:os";
import { osUser, resolveSessionFilePath } from "../paths.ts";
import { Session, type LaunchSpec } from "./session.ts";
import type { LoadSummary, SessionEventFrame, SessionSummary } from "../protocol/protocol.ts";
import type { EventRing } from "../protocol/ring.ts";

/** 会话启动超时：sudo + Node 启动 + 加载 pi 与 MCP，给足余量 */
const READY_TIMEOUT_MS = 30_000;
/** 空闲回收时间；控制面重启不影响，Agent 自己也在看 */
const IDLE_TIMEOUT_MS = 15 * 60_000;
/** 单 worker 最长生命周期，到期后下一次消息重建 */
const MAX_LIFETIME_MS = 12 * 60 * 60_000;
/** 已退出会话的事件留痕 TTL，防止闪断重连立刻 404 */
const EXITED_TTL_MS = 5 * 60_000;

/** 已退出会话的短期留痕 */
export type ExitedSession = {
  sessionId: string;
  epoch: string;
  pid: number;
  code: number | null;
  signal: string | null;
  exitedAt: number;
  ring: EventRing;
  summary: SessionSummary;
};

/** 启动会话需要的业务参数，路径由 Manager 根据 usersRoot 推导 */
export type StartRequest = {
  sessionId: string;
  userId: string;
  workspaceId: string;
  sessionFile: string | null;
  initConfig: Record<string, unknown>;
};

/**
 * 管理本机所有会话进程。
 * 同一 sessionId 重复 ensure 不会产生第二个进程（§19.2b 指令幂等）。
 */
export class SessionManager extends EventEmitter {
  private readonly sessions = new Map<string, Session>();
  private readonly exited = new Map<string, ExitedSession>();
  private readonly usersRoot: string;
  private readonly maxSessions: number;

  constructor(usersRoot: string, maxSessions: number) {
    super();
    this.usersRoot = usersRoot;
    this.maxSessions = maxSessions;
  }

  /** 启动或复用会话进程；复用时不重新下发 init */
  async ensure(
    request: StartRequest,
  ): Promise<{ pid: number; epoch: string; reused: boolean; sessionFile: string; piSessionId: string }> {
    const existing = this.sessions.get(request.sessionId);
    if (existing && existing.alive) {
      return {
        pid: existing.summary().pid,
        epoch: existing.epoch,
        reused: true,
        sessionFile: existing.relativeSessionFile,
        piSessionId: existing.piSessionId,
      };
    }

    const live = [...this.sessions.values()].filter((session) => session.alive).length;
    if (live >= this.maxSessions) {
      throw new Error(`worker session limit reached: ${this.maxSessions}`);
    }

    const resolvedFile = resolveSessionFilePath(
      this.usersRoot,
      request.userId,
      request.workspaceId,
      request.sessionId,
      request.sessionFile,
    );

    this.exited.delete(request.sessionId);

    const spec: LaunchSpec = {
      sessionId: request.sessionId,
      userId: request.userId,
      osUser: osUser(request.userId),
      cwd: `${this.usersRoot}/${request.userId}/workspaces/${request.workspaceId}`,
      agentDir: `${this.usersRoot}/${request.userId}/agent`,
      sessionDir: `${this.usersRoot}/${request.userId}/sessions/${request.workspaceId}`,
      sessionFile: resolvedFile.absolute,
      relativeSessionFile: resolvedFile.relative,
      initConfig: request.initConfig,
    };

    const session = new Session(spec);
    session.on("frame", (frame: SessionEventFrame) => this.emit("frame", frame));
    session.on("result", (result: { req_id: string; ok: boolean; error?: string }) =>
      this.emit("result", { sessionId: spec.sessionId, epoch: session.epoch, ...result }),
    );
    session.on("log", (log) => this.emit("log", log));
    session.on(
      "exit",
      (info: { sessionId: string; epoch: string; pid: number; code: number | null; signal: string | null }) => {
        this.exited.set(spec.sessionId, {
          sessionId: spec.sessionId,
          epoch: info.epoch,
          pid: info.pid,
          code: info.code,
          signal: info.signal,
          exitedAt: Date.now(),
          ring: session.ring,
          summary: session.summary(),
        });
        if (this.sessions.get(spec.sessionId) === session) {
          this.sessions.delete(spec.sessionId);
        }
        this.emit("exit", info);
      },
    );

    this.sessions.set(spec.sessionId, session);
    const pid = await session.start();
    await session.waitReady(READY_TIMEOUT_MS);
    return {
      pid,
      epoch: session.epoch,
      reused: false,
      sessionFile: resolvedFile.relative,
      piSessionId: session.piSessionId,
    };
  }

  /** 取会话句柄；不存在时返回 undefined，供指令转发使用 */
  get(sessionId: string): Session | undefined {
    return this.sessions.get(sessionId);
  }

  /** 取刚退出会话的留痕，过期自动清理 */
  getExited(sessionId: string): ExitedSession | undefined {
    const entry = this.exited.get(sessionId);
    if (!entry) {
      return undefined;
    }
    if (Date.now() - entry.exitedAt > EXITED_TTL_MS) {
      this.exited.delete(sessionId);
      return undefined;
    }
    return entry;
  }

  /** 关闭一个会话进程 */
  async shutdown(sessionId: string, graceMs = 10_000): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return false;
    }
    await session.shutdown(graceMs);
    if (this.sessions.get(sessionId) === session) {
      this.sessions.delete(sessionId);
    }
    return true;
  }

  /** 关闭所有会话进程，用于 Agent 停止或服务端排空 */
  async shutdownAll(graceMs = 10_000): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((sessionId) => this.shutdown(sessionId, graceMs)));
  }

  /** 本机所有会话摘要，写进 snapshot */
  summaries(): SessionSummary[] {
    return [...this.sessions.values()].map((session) => session.summary());
  }

  /** 负载摘要，随心跳上报 */
  load(freeBytes: number): LoadSummary {
    const live = [...this.sessions.values()].filter((session) => session.alive).length;
    return { sessions: live, max_sessions: this.maxSessions, load1: loadavg()[0] ?? 0, free_bytes: freeBytes };
  }

  /** 按空闲时间回收会话，并清理过期的退出留痕；由 daemon 定时调用 */
  reap(): string[] {
    const now = Date.now();
    for (const [sessionId, entry] of this.exited) {
      if (now - entry.exitedAt > EXITED_TTL_MS) {
        this.exited.delete(sessionId);
      }
    }

    const reaped: string[] = [];
    for (const [sessionId, session] of this.sessions) {
      const summary = session.summary();
      const idleMs = now - Date.parse(summary.last_seen_at);
      const ageMs = now - Date.parse(summary.started_at);
      const expired = idleMs > IDLE_TIMEOUT_MS || ageMs > MAX_LIFETIME_MS;
      if (expired && summary.state === "idle") {
        void session.shutdown(10_000).then(() => {
          if (this.sessions.get(sessionId) === session) {
            this.sessions.delete(sessionId);
          }
        });
        reaped.push(sessionId);
      }
    }
    return reaped;
  }
}
