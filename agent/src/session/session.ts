// 单个会话进程的生命周期：启动、转发指令、收集事件
// 对应 docs/design.md §8.2 与 §8.3.2
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { encodeFrame, readFrames, type DownFrame, type UpFrame } from "../protocol/frames.ts";
import type { Seq, SessionEventFrame, SessionState, SessionSummary } from "../protocol/protocol.ts";
import { EventRing } from "../protocol/ring.ts";

/** 会话进程入口：Agent exec run-worker 后由 run-worker 转交给它 */
const SESSION_ENTRY = process.env.XIAOLI_SESSION_ENTRY ?? "/opt/xiaoli/app/dist/session/session-proc.js";

/** 启动一个会话进程所需的全部参数，来自控制面的 ensure_session 指令 */
export type LaunchSpec = {
  sessionId: string;
  userId: string;
  osUser: string;
  cwd: string;
  agentDir: string;
  sessionDir: string;
  sessionFile: string | null;
  relativeSessionFile: string;
  initConfig: Record<string, unknown>;
};

/** 一个会话进程的句柄：持有子进程、事件缓冲和当前状态 */
export class Session extends EventEmitter {
  readonly spec: LaunchSpec;
  readonly epoch: string = randomUUID();
  readonly ring: EventRing;
  private child: ChildProcessWithoutNullStreams | null = null;
  private state: SessionState = "idle";
  private startedAt = new Date();
  private lastSeenAt = new Date();
  private nextSeq: Seq = 1;
  private ready = false;
  private _piSessionId = "";
  private _sessionFile: string;

  constructor(spec: LaunchSpec) {
    super();
    this.spec = spec;
    this.ring = new EventRing(spec.sessionId);
    this._sessionFile = spec.sessionFile ?? "";
  }

  /** 以用户身份启动会话进程并下发 init；成功时返回 pid */
  async start(): Promise<number> {
    if (this.child) {
      throw new Error("session already started");
    }

    const child = spawn(
      "/usr/bin/sudo",
      ["-n", "-u", this.spec.osUser, "/opt/xiaoli/bin/run-worker", "session", this.spec.sessionId],
      { stdio: ["pipe", "pipe", "pipe"] },
    ) as ChildProcessWithoutNullStreams;

    this.child = child;

    child.stderr.on("data", (chunk: Buffer) => {
      this.emit("log", { level: "warn", message: chunk.toString("utf8").trimEnd() });
    });

    child.on("exit", (code, signal) => {
      this.state = "failed";
      this.child = null;
      this.emit("exit", {
        sessionId: this.spec.sessionId,
        epoch: this.epoch,
        pid: child.pid ?? -1,
        code,
        signal,
      });
    });

    void this.pump(child);
    await this.send({
      type: "init",
      session_id: this.spec.sessionId,
      user_id: this.spec.userId,
      config: {
        ...this.spec.initConfig,
        cwd: this.spec.cwd,
        agent_dir: this.spec.agentDir,
        session_dir: this.spec.sessionDir,
        session_file: this.spec.sessionFile,
      },
    });
    return child.pid ?? -1;
  }

  /** 等待会话进程发出 ready，超时视为启动失败 */
  waitReady(timeoutMs: number): Promise<void> {
    if (this.ready) {
      return Promise.resolve();
    }
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.off("ready", onReady);
        reject(new Error(`session ${this.spec.sessionId} did not become ready in ${timeoutMs}ms`));
      }, timeoutMs);

      const onReady = () => {
        clearTimeout(timer);
        resolvePromise();
      };
      this.once("ready", onReady);
      this.once("exit", () => {
        clearTimeout(timer);
        this.off("ready", onReady);
        reject(new Error(`session ${this.spec.sessionId} exited before ready`));
      });
    });
  }

  /** 下发一条指令；进程不在时直接报错，不排队 */
  async send(frame: DownFrame): Promise<void> {
    const child = this.child;
    if (!child || !child.stdin.writable) {
      throw new Error("session process is not running");
    }
    child.stdin.write(encodeFrame(frame));
  }

  /** 优雅关闭：先发 shutdown，超时再 SIGTERM */
  async shutdown(graceMs: number): Promise<void> {
    const child = this.child;
    if (!child) {
      return;
    }
    this.state = "stopping";
    try {
      child.stdin.write(encodeFrame({ type: "shutdown", req_id: "shutdown" }));
    } catch {
      // stdin 已关闭，直接进入信号阶段
    }

    await new Promise<void>((resolvePromise) => {
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        resolvePromise();
      }, graceMs);
      child.once("exit", () => {
        clearTimeout(timer);
        resolvePromise();
      });
    });
  }

  /** 按序号补发事件；缓冲不够时调用方改发 snapshot */
  replay(fromSeq: Seq): SessionEventFrame[] {
    return this.ring.since(fromSeq);
  }

  summary(): SessionSummary {
    return {
      session_id: this.spec.sessionId,
      user_id: this.spec.userId,
      epoch: this.epoch,
      pid: this.child?.pid ?? -1,
      state: this.state,
      started_at: this.startedAt.toISOString(),
      last_seen_at: this.lastSeenAt.toISOString(),
    };
  }

  get alive(): boolean {
    return this.child !== null;
  }

  get piSessionId(): string {
    return this._piSessionId;
  }

  get relativeSessionFile(): string {
    return this.spec.relativeSessionFile;
  }

  get sessionFile(): string {
    return this._sessionFile;
  }

  private async pump(child: ChildProcessWithoutNullStreams): Promise<void> {
    try {
      for await (const frame of readFrames<UpFrame>(child.stdout)) {
        this.handle(frame);
      }
    } catch (error) {
      this.emit("log", {
        level: "error",
        message: `session ${this.spec.sessionId} protocol error: ${(error as Error).message}`,
      });
      child.kill("SIGTERM");
    }
  }

  private handle(frame: UpFrame): void {
    this.lastSeenAt = new Date();

    if (frame.type === "ready") {
      this.ready = true;
      this.state = "idle";
      this._piSessionId = frame.pi_session_id ?? "";
      if (frame.session_file) {
        this._sessionFile = frame.session_file;
      }
      this.emit("ready", frame);
      return;
    }

    if (frame.type === "event") {
      this.state = frame.kind === "status" ? this.state : "running";
      if (frame.kind === "done") {
        this.state = "idle";
      }
      const seq = this.nextSeq++;
      const upstream: SessionEventFrame = {
        type: "event",
        session_id: this.spec.sessionId,
        epoch: this.epoch,
        seq,
        kind: frame.kind as SessionEventFrame["kind"],
        payload: frame.payload,
      };
      this.ring.push(upstream);
      this.emit("frame", upstream);
      return;
    }

    if (frame.type === "result") {
      if (frame.ok) {
        this.state = "idle";
      }
      this.emit("result", frame);
      return;
    }

    this.emit("log", { level: frame.level, message: frame.message });
  }
}
