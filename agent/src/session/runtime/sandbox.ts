// OS 级进程沙箱执行器（Bubblewrap / bwrap）
// - Linux 生产环境（含 XIAOLI_WORKER_MODE=sudo）强制启用 bwrap，不可用时 fail-closed 抛 SANDBOX_UNAVAILABLE
// - 非 Linux 本地开发机默认标记为 disabled，退回 Phase 1 人工审批兜底

import type { BashOperations } from '@earendil-works/pi-coding-agent'
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import type { ApprovalPolicy } from '../../protocol/protocol.ts'
import { WIDER_MODES } from './escalation.ts'
import { resolveCanonicalPath } from './permission-runtime.ts'

export type SandboxBackendMode = 'bwrap' | 'disabled'
export type ConfinedMode = 'read-only' | 'workspace-write'

export const SANDBOX_UNAVAILABLE = 'SANDBOX_UNAVAILABLE'

/** 请求受限沙箱模式但宿主机无可用 bwrap 后端时抛出（绝不静默降级无沙箱执行） */
export class SandboxUnavailableError extends Error {
	readonly code = SANDBOX_UNAVAILABLE
	readonly mode: ConfinedMode

	constructor(mode: ConfinedMode, detail?: string) {
		super(
			`[${SANDBOX_UNAVAILABLE}] sandbox mode "${mode}" requires bubblewrap (bwrap) on this host; ` +
			'refusing to execute command unconfined.' +
			(detail ? ` Detail: ${detail}` : '')
		)
		this.name = 'SandboxUnavailableError'
		this.mode = mode
	}
}

/** 根据环境变量与平台解析沙箱后端模式；sudo 生产模式严禁显式关闭沙箱 */
export function resolveSandboxBackend(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform
): SandboxBackendMode {
	const explicit = env.XIAOLI_SANDBOX_BACKEND?.trim().toLowerCase()
	if (explicit === 'bwrap') {
		return 'bwrap'
	}
	if (explicit === 'disabled') {
		if (env.XIAOLI_WORKER_MODE === 'sudo') {
			return 'bwrap'
		}
		return 'disabled'
	}
	return platform === 'linux' ? 'bwrap' : 'disabled'
}

function isSameOrAncestor(dir: string, target: string): boolean {
	if (process.platform === 'win32') {
		const lowerDir = dir.toLowerCase()
		const lowerTarget = target.toLowerCase()
		return lowerTarget === lowerDir || lowerTarget.startsWith(lowerDir.endsWith(sep) ? lowerDir : lowerDir + sep)
	}
	return target === dir || target.startsWith(dir.endsWith(sep) ? dir : dir + sep)
}

/** 构造传递给 `bwrap` 的完整 argv 数组（纯函数，便于单测验证隔离边界） */
export function buildBwrapArgv(options: {
	mode: ConfinedMode;
	cwd: string;
	command: string;
	maskedDirs?: readonly string[];
	shellPath?: string;
}): string[] {
	const realCwd = resolveCanonicalPath(options.cwd)
	const argv: string[] = [
		'--die-with-parent',
		'--ro-bind',
		'/',
		'/',
		'--dev',
		'/dev',
		'--proc',
		'/proc',
		'--tmpfs',
		'/tmp'
	]

	if (options.mode === 'workspace-write') {
		argv.push('--bind', realCwd, realCwd)
	}

	const seen = new Set<string>()
	for (const rawDir of options.maskedDirs ?? []) {
		if (!rawDir || !rawDir.trim()) {
			continue
		}
		const resolved = resolve(rawDir)
		if (!existsSync(resolved)) {
			continue
		}
		const canonicalDir = resolveCanonicalPath(resolved)
		if (seen.has(canonicalDir)) {
			continue
		}
		// 跳过包含当前 workspace 的目录，避免把 cwd 一并遮蔽
		if (isSameOrAncestor(canonicalDir, realCwd)) {
			continue
		}
		seen.add(canonicalDir)
		argv.push('--tmpfs', canonicalDir)
	}

	argv.push('--chdir', realCwd, '--', options.shellPath ?? '/bin/bash', '-c', options.command)
	return argv
}

const SANDBOX_DENIAL_PATTERNS: readonly RegExp[] = [
	/read-only file system/i,
	/\bEROFS\b/,
	/permission denied/i,
	/operation not permitted/i,
	/\bEACCES\b/,
	/\bEPERM\b/
]

/** 根据退出码与输出文本启发式判断是否命中 OS 沙箱拒绝 */
export function isLikelySandboxDenial(output: string, exitCode: number | null): boolean {
	if (exitCode === null || exitCode === 0) {
		return false
	}
	return SANDBOX_DENIAL_PATTERNS.some((pattern) => pattern.test(output))
}

/** 构造统一的 OS 沙箱拒绝反馈提示文案，引导模型停止盲目重试或规范申请单次提权 */
export function formatSandboxDenialHint(mode: ConfinedMode, approvalPolicy: ApprovalPolicy): string {
	const base = `[sandbox-denied] Command failed under "${mode}" OS sandbox.`
	if (approvalPolicy === 'never') {
		return `${base} Approval prompts are disabled (never) in this session — do not request sandbox_permissions. Stop and explain the restriction to the user.`
	}
	const targets = WIDER_MODES[mode].map((item) => `"${item}"`).join(' or ')
	return `${base} If this action is necessary, re-run it with sandbox_permissions (${targets}) and a concise justification for one-shot user approval.`
}

export type BwrapProbeResult = { ok: true } | { ok: false; detail: string }

const probeCache = new Map<string, Promise<BwrapProbeResult>>()

/** 探测宿主 bwrap 是否真正可执行（结果按二进制路径缓存） */
export function probeBwrapAvailability(
	bwrapPath = process.env.XIAOLI_BWRAP_PATH ?? 'bwrap',
	spawnFn: typeof spawn = spawn,
	useCache = true
): Promise<BwrapProbeResult> {
	if (useCache) {
		const cached = probeCache.get(bwrapPath)
		if (cached) {
			return cached
		}
	}

	const probePromise = new Promise<BwrapProbeResult>((resolvePromise) => {
		let stderr = ''
		let settled = false
		const finish = (result: BwrapProbeResult) => {
			if (settled) return
			settled = true
			resolvePromise(result)
		}

		let child: ChildProcess
		try {
			child = spawnFn(bwrapPath, ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--', '/bin/true'], {
				stdio: ['ignore', 'ignore', 'pipe']
			})
		} catch (error) {
			finish({ ok: false, detail: (error as Error).message })
			return
		}

		child.stderr?.on('data', (chunk: Buffer) => {
			stderr += chunk.toString('utf8')
		})
		child.on('error', (error) => {
			finish({ ok: false, detail: error.message })
		})
		child.on('close', (code) => {
			if (code === 0) {
				finish({ ok: true })
			} else {
				const trimmed = stderr.trim()
				finish({ ok: false, detail: trimmed || `bwrap exited with code ${code ?? 'null'}` })
			}
		})
	})

	if (useCache) {
		probeCache.set(bwrapPath, probePromise)
	}
	return probePromise
}

function killChildTree(child: ChildProcess): void {
	if (!child.pid) {
		child.kill('SIGTERM')
		return
	}
	if (process.platform !== 'win32') {
		try {
			process.kill(-child.pid, 'SIGTERM')
			return
		} catch {
			// fall back to direct child kill
		}
	}
	child.kill('SIGTERM')
}

/** 构造通过 bwrap 沙箱包裹执行的 pi `BashOperations` 实现 */
export function createBwrapBashOperations(options: {
	mode: ConfinedMode;
	cwd: string;
	maskedDirs: readonly string[];
	bwrapPath?: string;
	shellPath?: string;
	probe?: () => Promise<BwrapProbeResult>;
	spawnFn?: typeof spawn;
}): BashOperations {
	const bwrapPath = options.bwrapPath ?? process.env.XIAOLI_BWRAP_PATH ?? 'bwrap'
	const spawnFn = options.spawnFn ?? spawn
	const probe = options.probe ?? (() => probeBwrapAvailability(bwrapPath, spawnFn))

	return {
		exec: async (command, cwd, execOptions) => {
			const probed = await probe()
			if (!probed.ok) {
				throw new SandboxUnavailableError(options.mode, probed.detail)
			}

			const argv = buildBwrapArgv({
				mode: options.mode,
				cwd: cwd || options.cwd,
				command,
				maskedDirs: options.maskedDirs,
				shellPath: options.shellPath
			})

			return new Promise<{ exitCode: number | null }>((resolvePromise, reject) => {
				let timedOut = false
				let aborted = false
				let settled = false
				let timer: NodeJS.Timeout | undefined

				const child = spawnFn(bwrapPath, argv, {
					cwd: cwd || options.cwd,
					env: execOptions.env ?? process.env,
					stdio: ['ignore', 'pipe', 'pipe'],
					detached: process.platform !== 'win32'
				})

				const cleanup = () => {
					if (timer) {
						clearTimeout(timer)
						timer = undefined
					}
					if (execOptions.signal && onAbort) {
						execOptions.signal.removeEventListener('abort', onAbort)
					}
				}

				const onAbort = execOptions.signal
					? () => {
						aborted = true
						killChildTree(child)
					}
					: undefined

				if (execOptions.signal && onAbort) {
					if (execOptions.signal.aborted) {
						aborted = true
						killChildTree(child)
						reject(new Error('aborted'))
						return
					}
					execOptions.signal.addEventListener('abort', onAbort, { once: true })
				}

				if (execOptions.timeout !== undefined && execOptions.timeout > 0) {
					timer = setTimeout(() => {
						timedOut = true
						killChildTree(child)
					}, execOptions.timeout * 1000)
					timer.unref()
				}

				child.stdout?.on('data', (chunk: Buffer) => execOptions.onData(chunk))
				child.stderr?.on('data', (chunk: Buffer) => execOptions.onData(chunk))

				child.on('error', (error) => {
					if (settled) return
					settled = true
					cleanup()
					reject(error)
				})

				child.on('close', (code, signal) => {
					if (settled) return
					settled = true
					cleanup()
					if (aborted) {
						reject(new Error('aborted'))
						return
					}
					if (timedOut) {
						reject(new Error(`timeout:${execOptions.timeout}`))
						return
					}
					if (code === null && signal) {
						resolvePromise({ exitCode: 128 })
						return
					}
					resolvePromise({ exitCode: code })
				})
			})
		}
	}
}
