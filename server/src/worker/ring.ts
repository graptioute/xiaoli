import type {Seq, UpstreamEvent} from '../protocol/protocol.ts'


export const RING_CAPACITY = 2000

export class SessionEventRing {
  private readonly capacity: number
  private readonly frames: UpstreamEvent[] = []
  private droppedThrough = 0
  private lastSeq: Seq = 0

  constructor(capacity = RING_CAPACITY) {
    this.capacity = capacity
  }

  push(frame: UpstreamEvent) {
    this.frames.push(frame)
    this.lastSeq = frame.seq
    while (this.frames.length > this.capacity) {
      const dropped = this.frames.shift()
      if (dropped) {
        this.droppedThrough = dropped.seq
      }
    }
  }

  has (fromSeq: Seq): boolean {
    if (fromSeq > this.lastSeq) {
      return true
    }

    if (fromSeq <= this.droppedThrough) {
      return false
    }

    return this.frames.length === 0  || (this.frames[0]?.seq ?? 0) <= fromSeq
  }

  since(fromSeq: Seq): UpstreamEvent[] {
    return this.frames.filter(f => f.seq >= fromSeq)
  }

  get latestSeq (): Seq {
    return this.lastSeq
  }
}
