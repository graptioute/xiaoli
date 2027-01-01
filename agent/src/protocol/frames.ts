// 会话进程帧的编解码：Agent ↔ session-proc 走换行分隔 JSON
// 对应 docs/design.md §8.3.2
import { createInterface } from 'node:readline'
import type { EventKind, MessageAttachment, RuntimeModelConfig, RuntimePermissionConfig } from './protocol.ts'

/** 单帧上限 1 MiB，超出视为协议错误 */
export const MAX_FRAME_BYTES = 1024 * 1024

/** 下行帧：Agent 发给会话进程 */
export type DownFrame =
	| { type: 'init'; session_id: string; user_id: string; config: Record<string, unknown> }
	| { type: 'prompt'; req_id: string; text: string; attachments?: MessageAttachment[]; behavior?: string; client_message_id?: string }
	| { type: 'abort'; req_id: string }
	| { type: 'set_model'; req_id: string; model_config: RuntimeModelConfig }
	| { type: 'set_permission'; req_id: string; permission_config: RuntimePermissionConfig }
	| { type: 'approval_response'; req_id: string; approval_id: string; outcome: 'allowed-once' | 'rejected' }
	| { type: 'compact'; req_id: string }
	| { type: 'shutdown'; req_id: string };

/** 上行帧：会话进程发给 Agent */
export type UpFrame =
	| { type: 'ready'; pid: number; pi_version: string; session_file: string; pi_session_id: string }
	| { type: 'event'; kind: EventKind; seq: number; payload: unknown }
	| { type: 'result'; req_id: string; ok: boolean; error?: string }
	| { type: 'log'; level: 'info' | 'warn' | 'error'; message: string };

/** 把帧编码成一行换行分隔的 JSON */
export function encodeFrame(frame: DownFrame | UpFrame): string {
	const line = JSON.stringify(frame)
	if (Buffer.byteLength(line) > MAX_FRAME_BYTES) {
		throw new Error('frame exceeds 1 MiB')
	}
	return line + '\n'
}

/**
 * 从可读流上逐行解析帧。
 * 同一个编解码器，两个方向各自实例化：Agent 读上行、会话进程读下行。
 */
export function readFrames<T extends DownFrame | UpFrame>(stream: NodeJS.ReadableStream): AsyncGenerator<T> {
	const lines = createInterface({ input: stream, crlfDelay: Infinity })
	return (async function* () {
		for await (const line of lines) {
			if (line.trim() === '') {
				continue
			}
			if (Buffer.byteLength(line) > MAX_FRAME_BYTES) {
				throw new Error('frame exceeds 1 MiB')
			}
			const parsed: unknown = JSON.parse(line)
			if (typeof parsed !== 'object' || parsed === null || typeof (parsed as { type?: unknown }).type !== 'string') {
				throw new Error('frame is missing a type')
			}
			yield parsed as T
		}
	})()
}
