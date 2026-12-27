import type { Seq, UpstreamEvent } from '../../protocol/protocol.ts'


const RING_CAPACITY = 10_000

type ResumePlan = {
	resumed: boolean
	replay: UpstreamEvent[]
	epoch: string | null
	latestSeq: Seq
}

/**
 * 控制面每会话事件环形缓冲（默认容量 10,000 帧，按 `epoch` 隔离）。
 * 与 `transport/session-connection.ts` 的重连游标相互独立，专供下游浏览器 SSE 断点续传与溢出判定。
 */
export class SessionEventRing {
	private readonly capacity: number
	private readonly frames: UpstreamEvent[] = []
	private droppedThrough = 0
	private lastSeq: Seq = 0

	constructor(capacity = RING_CAPACITY) {
		this.capacity = capacity
	}

	private _epoch: string | null = null

	get epoch(): string | null {
		return this._epoch
	}

	get latestSeq(): Seq {
		return this.lastSeq
	}

	/**
	 * 仅在 `epoch` 变化时清空旧缓冲并归零序号；同 `epoch` 下保持现状。
	 * 用于 `sendMessage` 等只知晓 `epoch` 而未知 `latest_seq` 的场景。
	 */
	syncEpoch(epoch: string): void {
		if (this._epoch === epoch) {
			return
		}
		this._epoch = epoch
		this.frames.length = 0
		this.droppedThrough = 0
		this.lastSeq = 0
	}

	/**
	 * 用上游 `session_snapshot` 的 `(epoch, latestSeq)` 对齐缓冲基准。
	 * 与 `syncEpoch` 不同：即使同 `epoch`，只要远端 `latestSeq > lastSeq`（如控制面重启后复用长跑会话），
	 * 也推进 `droppedThrough` 与 `lastSeq` 并清空旧帧，防止对已丢失区间误判为可续传。
	 */
	applySnapshot(epoch: string, latestSeq: Seq): void {
		// 即使同 epoch，只要远端已领先本地，就推进 droppedThrough 到 latestSeq 强制前端全量同步
		if (this._epoch !== epoch || latestSeq > this.lastSeq) {
			this._epoch = epoch
			this.frames.length = 0
			this.droppedThrough = latestSeq
			this.lastSeq = latestSeq
		}
	}

	/** 追加新事件帧（同 `epoch` 内按 `seq` 单调去重），超出容量时淘汰最旧帧并推进 `droppedThrough`。 */
	push(frame: UpstreamEvent) {
		if (this._epoch !== frame.epoch) {
			this.syncEpoch(frame.epoch)
		}
		if (frame.seq <= this.lastSeq) {
			return
		}
		this.frames.push(frame)
		this.lastSeq = frame.seq
		// 以最后一条被淘汰帧的 seq 作为准确缺口边界，供 has() 判定续传可行性
		while (this.frames.length > this.capacity) {
			const dropped = this.frames.shift()
			if (dropped) {
				this.droppedThrough = dropped.seq
			}
		}
	}

	since(fromSeq: Seq): UpstreamEvent[] {
		return this.frames.filter(f => f.seq >= fromSeq)
	}

	/**
	 * 根据客户端携带的 `(lastSeq, queryEpoch)` 生成 SSE 断点续传计划：
	 * 仅当 `epoch` 匹配、`lastSeq <= this.lastSeq` 且 `lastSeq + 1` 未被淘汰时返回 `resumed: true` 与待补发帧。
	 */
	planResume(lastSeq: Seq | null, queryEpoch?: string): ResumePlan {
		// epoch 失配、客户端序号超前或下一帧已被淘汰时，一律判定为不可续传（回退 snapshot）
		const epochMatches =
			this._epoch !== null && (queryEpoch === undefined || queryEpoch === this._epoch)
		const resumed =
			lastSeq !== null &&
			epochMatches &&
			lastSeq <= this.lastSeq &&
			this.has(lastSeq + 1)

		return {
			resumed,
			replay: resumed ? this.since(lastSeq + 1) : [],
			epoch: this._epoch,
			latestSeq: this.lastSeq
		}
	}

	private has(fromSeq: Seq): boolean {
		if (fromSeq > this.lastSeq) {
			return true
		}

		if (fromSeq <= this.droppedThrough) {
			return false
		}

		return this.frames.length === 0 || (this.frames[0]?.seq ?? 0) <= fromSeq
	}
}
