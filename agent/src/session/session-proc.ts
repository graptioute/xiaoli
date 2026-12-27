// 会话进程薄入口：保持编译产物位于 dist/session/session-proc.js（run-worker 默认入口）
// 业务调度与生命周期收敛在 runtime/proc-runtime.ts
import type { DownFrame } from '../protocol/frames.ts'
import { encodeFrame, readFrames } from '../protocol/frames.ts'
import { SessionProcRuntime } from './runtime/proc-runtime.ts'

const runtime = new SessionProcRuntime({
	send: (frame) => {
		process.stdout.write(encodeFrame(frame))
	},
	exit: (code) => {
		process.exit(code)
	},
})

for await (const frame of readFrames<DownFrame>(process.stdin)) {
	await runtime.handleFrame(frame)
}
