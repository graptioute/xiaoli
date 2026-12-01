// 每会话事件环形缓冲：控制面断线期间保留事件，重连后按序号补发
// 对应 docs/design.md §8.3.3 重连语义
import type { Seq, Upstream } from "./protocol.ts";

type EventFrame = Extract<Upstream, { type: "event" }>;

/** 环形缓冲容量；按 §8.3.3 约等于 5 分钟的事件 */
export const RING_CAPACITY = 2000;

/**
 * 保存一个会话最近的事件，支持按序号查询。
 * 超出容量时淘汰最旧的，调用方通过 has 判断是否需要退回 snapshot。
 */
export class EventRing {
  readonly sessionId: string;
  private readonly capacity: number;
  private readonly frames: EventFrame[] = [];
  /** 已经淘汰的第一条序号；缓冲为空时为最后写过的序号 + 1 */
  private droppedThrough = 0;
  private lastSeq: Seq = 0;

  constructor(sessionId: string, capacity: number = RING_CAPACITY) {
    this.sessionId = sessionId;
    this.capacity = capacity;
  }

  /** 追加一帧事件；序号由调用方保证单调递增 */
  push(frame: EventFrame): void {
    this.frames.push(frame);
    this.lastSeq = frame.seq;
    while (this.frames.length > this.capacity) {
      const dropped = this.frames.shift();
      if (dropped) {
        this.droppedThrough = dropped.seq;
      }
    }
  }

  /** 是否还能从 fromSeq 补发；false 表示需要改发 snapshot */
  has(fromSeq: Seq): boolean {
    if (fromSeq > this.lastSeq) {
      return true;
    }
    if (fromSeq <= this.droppedThrough) {
      return false;
    }
    return this.frames.length === 0 || (this.frames[0]?.seq ?? 0) <= fromSeq;
  }

  /** 取 fromSeq 之后的事件，包含 fromSeq 本身 */
  since(fromSeq: Seq): EventFrame[] {
    return this.frames.filter((frame) => frame.seq >= fromSeq);
  }

  /** 最后写入的序号，用于新订阅者从 next 开始 */
  get next(): Seq {
    return this.lastSeq + 1;
  }

  get size(): number {
    return this.frames.length;
  }
}
