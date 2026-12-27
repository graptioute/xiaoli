/**
 * Snowflake 64 位 ID 生成器。
 *
 * 位布局：| 1 bit 符号位(恒 0) | 41 bit 毫秒时间戳(相对 EPOCH) | 10 bit nodeId | 12 bit sequence |
 *
 * 64 位整数超出 JS Number 安全范围（2^53），因此内部使用 bigint 计算，对外统一输出十进制字符串。
 */

export const MAX_NODE_ID = 1023

/** 自定义纪元：2026-01-01T00:00:00Z */
const EPOCH = 1767225600000n
const NODE_BITS = 10n
const SEQ_BITS = 12n
const MAX_SEQ = (1n << SEQ_BITS) - 1n
/** 允许原地等待追平的最大时钟回拨幅度（毫秒），超过则直接抛错以避免生成重复 ID */
const MAX_BACKWARD_MS = 5

export class Snowflake {
	readonly #node: bigint
	#lastMs = -1
	#seq = 0n

	constructor(nodeId: number) {
		if (!Number.isInteger(nodeId) || nodeId < 0 || nodeId > MAX_NODE_ID) {
			throw new Error(`invalid snowflake node id: ${nodeId}`)
		}
		this.#node = BigInt(nodeId)
	}

	next(): string {
		let ms = this.#currentMs()
		if (ms === this.#lastMs) {
			this.#seq = (this.#seq + 1n) & MAX_SEQ
			if (this.#seq === 0n) {
				ms = this.#waitNextMs()
			}
		} else {
			this.#seq = 0n
		}
		this.#lastMs = ms

		const id = ((BigInt(ms) - EPOCH) << (NODE_BITS + SEQ_BITS)) | (this.#node << SEQ_BITS) | this.#seq
		return id.toString()
	}

	/** 读取当前毫秒；小幅回拨时自旋等待追平上次时间戳，大幅回拨时抛错 */
	#currentMs(): number {
		let ms = Date.now()
		if (ms >= this.#lastMs) {
			return ms
		}
		const drift = this.#lastMs - ms
		if (drift > MAX_BACKWARD_MS) {
			throw new Error(`clock moved backwards by ${drift}ms`)
		}
		while (ms < this.#lastMs) {
			ms = Date.now()
		}
		return ms
	}

	/** 当前毫秒内 sequence 已耗尽，自旋等待进入下一毫秒 */
	#waitNextMs(): number {
		let ms = Date.now()
		while (ms <= this.#lastMs) {
			ms = Date.now()
		}
		return ms
	}
}
