// 会话进程入口：把 pi SDK 包成平台事件流
//
// 对应 docs/design.md §8.4。支持：
//   - init / prompt / abort / set_model / shutdown
//   - 文本增量、思考增量、工具调用与终端 stopReason 兜底
//
// 生命周期：
//   stdin 收到 init      → 创建 AgentSession → 订阅事件 → 回 ready
//   收到 prompt          → 调 session.prompt() → 事件经 stdout 回传
//   收到 set_model       → 注册并切换到目标模型/思考级别 → 回 result
//   收到 shutdown        → dispose 后退出

import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {
	type AgentSession,
	createAgentSession,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from '@earendil-works/pi-coding-agent'
import type {DownFrame, UpFrame} from '../protocol/frames.ts'
import {encodeFrame, readFrames} from '../protocol/frames.ts'
import type {RuntimeModelConfig, ThinkingLevel} from '../protocol/protocol.ts'
import {createEventMapper} from './event-mapper.ts'
import {
	createModelRegistryState,
	resolveAndRegisterModel,
	resolveEffectiveThinkingLevel,
} from './model-config.ts'

/** init 帧里携带的配置，字段对应 docs/design.md §8.3.2 */
type InitConfig = {
	cwd: string;
	agent_dir: string;
	session_dir: string;
	session_file: string | null;
	/** 结构化运行时模型配置（优先使用） */
	model_config?: RuntimeModelConfig;
	/** 模型 provider id；缺省时用 settings 里的默认模型 */
	provider?: string;
	/** 模型 id；缺省时用 settings 里的默认模型 */
	model?: string;
	/** 协议类型，如 anthropic-messages / openai-completions */
	api?: string;
	/** 可选自定义 API 地址 */
	base_url?: string;
	/** 思考级别 */
	thinking_level?: ThinkingLevel;
	/** 最大输出 token 上限（可选覆盖） */
	max_tokens?: number;
	/** 模型密钥；只在内存里，不落盘 */
	api_key?: string;
};

/** 写一行上行帧到 stdout */
function send(frame: UpFrame): void {
	process.stdout.write(encodeFrame(frame))
}

function extractInitModelConfig(config: InitConfig): RuntimeModelConfig | null {
	if (config.model_config && config.model_config.provider && config.model_config.model) {
		return config.model_config
	}
	if (config.provider && config.model) {
		return {
			provider: config.provider,
			model: config.model,
			...(config.api ? { api: config.api } : {}),
			...(config.base_url ? { base_url: config.base_url } : {}),
			...(config.api_key ? { api_key: config.api_key } : {}),
			...(config.max_tokens ? { max_tokens: config.max_tokens } : {}),
			...(config.thinking_level ? { thinking_level: config.thinking_level } : {}),
		}
	}
	return null
}

/** 初始化 pi 会话 */
async function createSession(config: InitConfig): Promise<{
	session: AgentSession;
	sessionManager: SessionManager;
	modelRuntime: ModelRuntime;
}> {
	mkdirSync(config.cwd, { recursive: true })
	mkdirSync(config.session_dir, { recursive: true })

	const settingsManager = SettingsManager.create(config.cwd, config.agent_dir)
	const modelRuntime = await ModelRuntime.create({
		authPath: join(config.agent_dir, 'auth.json'),
		modelsPath: join(config.agent_dir, 'models.json'),
	})

	const modelSpec = extractInitModelConfig(config)
	let selectedModel: NonNullable<ReturnType<ModelRuntime['getModel']>> | undefined
	let effectiveThinkingLevel: ThinkingLevel | undefined = config.thinking_level

	if (modelSpec) {
		selectedModel = await resolveAndRegisterModel(modelRuntime, modelRegistryState, modelSpec)
		effectiveThinkingLevel = resolveEffectiveThinkingLevel(modelSpec, selectedModel.reasoning)
	}

	const sessionManager =
		config.session_file && config.session_file.trim().length > 0
			? SessionManager.open(config.session_file, config.session_dir, config.cwd)
			: SessionManager.create(config.cwd, config.session_dir)

	const { session } = await createAgentSession({
		cwd: config.cwd,
		agentDir: config.agent_dir,
		modelRuntime,
		model: selectedModel,
		sessionManager,
		settingsManager,
		thinkingLevel: effectiveThinkingLevel,
		// 本版只开放读、写、bash、edit 四个内置工具，MCP 后续版本再加
		tools: ['read', 'bash', 'edit', 'write'],
	})

	return { session, sessionManager, modelRuntime }
}

const modelRegistryState = createModelRegistryState()
let activeModelRuntime: ModelRuntime | null = null
let session: AgentSession | null = null
let seq = 1

/** 当前正在跑的那次 prompt，用于 abort 时对齐 */
let inflight: Promise<void> | null = null

for await (const frame of readFrames<DownFrame>(process.stdin)) {
	if (frame.type === 'init') {
		const config = frame.config as unknown as InitConfig
		try {
			const created = await createSession(config)
			session = created.session
			activeModelRuntime = created.modelRuntime
			const mapEvent = createEventMapper()
			session.subscribe((event) => {
				for (const mapped of mapEvent(event)) {
					send({ type: 'event', kind: mapped.kind, seq: seq++, payload: mapped.payload })
				}
			})

			send({
				type: 'ready',
				pid: process.pid,
				pi_version: process.env.npm_package_version ?? 'unknown',
				session_file: created.sessionManager.getSessionFile() ?? config.session_file ?? '',
				pi_session_id: created.sessionManager.getSessionId(),
			})

			// init 自身也要回一个 result，控制面的 ensure_session 靠它判断成功
			send({ type: 'result', req_id: 'init', ok: true })
		} catch (error) {
			send({ type: 'result', req_id: 'init', ok: false, error: (error as Error).message })
			process.exit(1)
		}
		continue
	}

	if (frame.type === 'prompt') {
		if (!session) {
			send({ type: 'result', req_id: frame.req_id, ok: false, error: 'session not initialized' })
			continue
		}

		const behavior = frame.behavior === 'steer' ? 'steer' : frame.behavior === 'follow_up' ? 'followUp' : undefined
		inflight = session
			.prompt(frame.text, { streamingBehavior: behavior })
			.then(() => {
				send({ type: 'result', req_id: frame.req_id, ok: true })
			})
			.catch((error: Error) => {
				send({ type: 'event', kind: 'error', seq: seq++, payload: { message: error.message, retryable: false } })
				send({ type: 'result', req_id: frame.req_id, ok: false, error: error.message })
			})
			.finally(() => {
				inflight = null
			})
		continue
	}

	if (frame.type === 'set_model') {
		if (!session || !activeModelRuntime) {
			send({ type: 'result', req_id: frame.req_id, ok: false, error: 'session not initialized' })
			continue
		}
		if (inflight !== null) {
			send({ type: 'result', req_id: frame.req_id, ok: false, error: 'cannot switch model while a turn is running' })
			continue
		}
		try {
			const nextModel = await resolveAndRegisterModel(activeModelRuntime, modelRegistryState, frame.model_config)
			await session.setModel(nextModel)
			const nextThinking = resolveEffectiveThinkingLevel(frame.model_config, nextModel.reasoning)
			if (nextThinking !== undefined) {
				session.setThinkingLevel(nextThinking)
			}
			send({ type: 'result', req_id: frame.req_id, ok: true })
		} catch (error) {
			send({ type: 'result', req_id: frame.req_id, ok: false, error: (error as Error).message })
		}
		continue
	}

	if (frame.type === 'abort') {
		if (!session) {
			send({ type: 'result', req_id: frame.req_id, ok: false, error: 'session not initialized' })
			continue
		}
		await session.abort().catch(() => undefined)
		send({ type: 'result', req_id: frame.req_id, ok: true })
		continue
	}

	if (frame.type === 'shutdown') {
		// 等当前这轮结束，避免 dispose 打断已产生的副作用
		await inflight?.catch(() => undefined)
		session?.dispose()
		send({ type: 'result', req_id: frame.req_id, ok: true })
		process.exit(0)
	}

	// compact 本版不支持，明确拒绝而不是静默忽略
	send({ type: 'result', req_id: frame.req_id, ok: false, error: `unsupported frame: ${frame.type}` })
}
