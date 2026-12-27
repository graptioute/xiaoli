import { randomUUID } from 'node:crypto'
import { Snowflake } from './snowflake.ts'

let generator: Snowflake | null = null

/** 进程启动时以配置的 nodeId 初始化全局 Snowflake 生成器 */
export function initIdGenerator(nodeId: number): void {
	generator = new Snowflake(nodeId)
}

/** 生成落库实体 ID（Snowflake 十进制字符串） */
export function newId(): string {
	if (!generator) {
		throw new Error('id generator not initialized: call initIdGenerator() first')
	}
	return generator.next()
}

/** 生成不落库的关联 ID（如 worker 指令 req_id、JWT jti） */
export function newRequestId(): string {
	return randomUUID()
}
