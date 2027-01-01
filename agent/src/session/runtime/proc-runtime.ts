// 会话子进程运行时：封装 DownFrame 分发、pi AgentSession 生命周期与并发 prompt 追踪
import {
	type AgentSessionEvent,
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager
} from '@earendil-works/pi-coding-agent'
// 独立于 process.stdin / stdout / exit，便于直接进行单元测试
import { mkdirSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import type { DownFrame, UpFrame } from '../../protocol/frames.ts'
import type { MessageAttachment, RuntimeModelConfig, ThinkingLevel } from '../../protocol/protocol.ts'
import {
	formatPromptWithAttachments,
	isValidAttachmentPath,
	MAX_PROMPT_IMAGE_BYTES,
	MAX_PROMPT_IMAGES,
} from '../attachments.ts'
import { createEventMapper } from './event-mapper.ts'
import {
	createModelRegistryState,
	extractInitModelConfig,
	type InitConfig,
	type ModelRegistryState,
	resolveAndRegisterModel,
	resolveEffectiveThinkingLevel
} from './model-config.ts'
import { createPermissionExtension, PermissionRuntime } from './permission-runtime.ts'

/** 可传入 pi session.prompt() 的图片多模态块 */
export type PromptImageInput = {
	type: 'image';
	data: string;
	mimeType: string;
};

/** SessionProcRuntime 操作单个会话实例的最小句柄契约 */
export type ProcSessionHandle = {
	subscribe: (listener: (event: AgentSessionEvent) => void) => (() => void) | void;
	prompt: (
		text: string,
		opts?: { streamingBehavior?: 'steer' | 'followUp'; images?: PromptImageInput[] },
	) => Promise<void>;
	supportsImageInput?: () => boolean;
	abort: () => Promise<void>;
	switchModel: (spec: RuntimeModelConfig) => Promise<void>;
	dispose: () => void;
};

/** 创建会话后的返回值 */
export type CreatedProcSession = {
	session: ProcSessionHandle;
	sessionFile: string;
	piSessionId: string;
};

/** SessionProcRuntime 外部依赖（便于单测注入桩实现） */
export type ProcRuntimeDeps = {
	send: (frame: UpFrame) => void;
	exit: (code: number) => void;
	createSession?: (config: InitConfig, permissionRuntime: PermissionRuntime) => Promise<CreatedProcSession>;
	approvalTimeoutMs?: number;
	pid?: number;
	piVersion?: string;
};

/** 引导模型输出可点击的工作区文件 Markdown 链接，前端会拦截并在右侧面板打开定位 */
const WORKSPACE_FILE_LINK_PROMPT = [
	'When referencing files or code locations inside the current workspace in your final answers, format them as Markdown links using the `workspace://` scheme with paths relative to the workspace root (using forward slashes `/`).',
	'- File link: `[FileName.ext](workspace://path/to/FileName.ext)`',
	'- Single line: `[FileName.ext:42](workspace://path/to/FileName.ext#L42)`',
	'- Line range: `[FileName.ext:10-20](workspace://path/to/FileName.ext#L10-L20)`',
	'- Do not use `workspace://` for external web URLs or files outside the current workspace.',
].join('\n')

/** 引导模型解读消息末尾的结构化附件块并按需用工具读取工作区文件 */
const ATTACHMENTS_SYSTEM_PROMPT = [
	'When a user message ends with a `<xiaoli-attachments version="1">` JSON block, it lists files uploaded by the user into the current workspace.',
	'- Each entry contains `name`, `path` (relative to the workspace root), `mime`, `size`, and `kind` (`"image"` or `"file"`).',
	'- Image attachments are already attached directly as vision input when the active model supports image input; otherwise inspect them or process them via workspace tools.',
	'- For text/code/config files, use `read` with the given relative `path`. For binary formats (PDF, Excel, Word, archives, etc.), use `bash` with appropriate CLI tools or scripts.',
].join('\n')

/** 使用 pi SDK 初始化真实的 AgentSession */
async function createPiProcSession(
	config: InitConfig,
	modelRegistryState: ModelRegistryState,
	permissionRuntime: PermissionRuntime,
): Promise<CreatedProcSession> {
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

	// 传入固定 session_file 时用 open 复用原文件（保证重启后 piSessionId 不变），否则新建
	const sessionManager =
		config.session_file && config.session_file.trim().length > 0
			? SessionManager.open(config.session_file, config.session_dir, config.cwd)
			: SessionManager.create(config.cwd, config.session_dir)

	const resourceLoader = new DefaultResourceLoader({
		cwd: config.cwd,
		agentDir: config.agent_dir,
		settingsManager,
		noExtensions: true,
		extensionFactories: [createPermissionExtension(permissionRuntime, config.cwd)],
		appendSystemPrompt: [WORKSPACE_FILE_LINK_PROMPT, ATTACHMENTS_SYSTEM_PROMPT],
	})
	await resourceLoader.reload()

	const { session } = await createAgentSession({
		cwd: config.cwd,
		agentDir: config.agent_dir,
		modelRuntime,
		model: selectedModel,
		resourceLoader,
		sessionManager,
		settingsManager,
		thinkingLevel: effectiveThinkingLevel,
		// 本版只开放读、写、bash、edit 四个内置工具，MCP 后续版本再加
		tools: ['read', 'bash', 'edit', 'write'],
	})
	await session.bindExtensions({ mode: 'rpc' })

	const handle: ProcSessionHandle = {
		subscribe: (listener) => session.subscribe(listener),
		prompt: (text, opts) => session.prompt(text, opts),
		supportsImageInput: () => Boolean(session.model?.input?.includes('image')),
		abort: () => session.abort(),
		switchModel: async (spec) => {
			// 先注册并切换模型，再根据目标模型的 reasoning 能力对齐思考级别
			const nextModel = await resolveAndRegisterModel(modelRuntime, modelRegistryState, spec)
			await session.setModel(nextModel)
			const nextThinking = resolveEffectiveThinkingLevel(spec, nextModel.reasoning)
			if (nextThinking !== undefined) {
				session.setThinkingLevel(nextThinking)
			}
		},
		dispose: () => session.dispose(),
	}

	return {
		session: handle,
		sessionFile: sessionManager.getSessionFile() ?? config.session_file ?? '',
		piSessionId: sessionManager.getSessionId(),
	}
}

/**
 * 会话子进程的核心状态机与帧处理器。
 *
 * 生命周期：
 * - init     → 创建 AgentSession → 订阅归一化事件 → 回 ready（失败回 result + exit(1)）
 * - prompt   → 后台启动并登记到 activePrompts（支持 steer / follow_up 并发）
 * - set_model→ 仅允许在 activePrompts 为空时切换
 * - abort    → 转发中止当前轮次
 * - shutdown → 等待全部 activePrompts 结束后 dispose 并 exit(0)
 */
export class SessionProcRuntime {
	private readonly modelRegistryState = createModelRegistryState()
	private readonly send: (frame: UpFrame) => void
	private readonly exit: (code: number) => void
	private readonly createSession: (config: InitConfig, permissionRuntime: PermissionRuntime) => Promise<CreatedProcSession>
	private readonly approvalTimeoutMs?: number
	private readonly pid: number
	private readonly piVersion: string

	private session: ProcSessionHandle | null = null
	private permissionRuntime: PermissionRuntime | null = null
	private cwd = ''
	private seq = 1
	/** 追踪全部进行中的 prompt，避免并发 steer / follow_up 时单变量互相覆盖 */
	private readonly activePrompts = new Set<Promise<void>>()

	constructor(deps: ProcRuntimeDeps) {
		this.send = deps.send
		this.exit = deps.exit
		this.approvalTimeoutMs = deps.approvalTimeoutMs
		this.createSession =
			deps.createSession ??
			((config, permissionRuntime) => createPiProcSession(config, this.modelRegistryState, permissionRuntime))
		this.pid = deps.pid ?? process.pid
		this.piVersion = deps.piVersion ?? process.env.npm_package_version ?? 'unknown'
	}

	/** 处理单条来自 Agent 的下行控制帧 */
	async handleFrame(frame: DownFrame): Promise<void> {
		switch (frame.type) {
			case 'init':
				await this.handleInit(frame.config as unknown as InitConfig)
				return
			case 'prompt':
				this.handlePrompt(frame)
				return
			case 'set_model':
				await this.handleSetModel(frame)
				return
			case 'set_permission':
				this.handleSetPermission(frame)
				return
			case 'approval_response':
				this.handleApprovalResponse(frame)
				return
			case 'abort':
				await this.handleAbort(frame.req_id)
				return
			case 'shutdown':
				await this.handleShutdown(frame.req_id)
				return
			default:
				// compact 等指令本版暂不支持，明确拒绝而不是静默忽略
				this.send({ type: 'result', req_id: frame.req_id, ok: false, error: `unsupported frame: ${frame.type}` })
		}
	}

	private async handleInit(config: InitConfig): Promise<void> {
		// 拒绝重复 init，避免覆盖当前会话句柄或泄漏旧的 subscribe 监听
		if (this.session) {
			this.send({ type: 'result', req_id: 'init', ok: false, error: 'session already initialized' })
			return
		}
		const permissionRuntime = new PermissionRuntime({
			initialConfig: config.permission_config,
			approvalTimeoutMs: this.approvalTimeoutMs,
			emitEvent: (kind, payload) => {
				this.send({ type: 'event', kind, seq: this.seq++, payload })
			},
		})
		this.permissionRuntime = permissionRuntime
		try {
			const created = await this.createSession(config, permissionRuntime)
			this.session = created.session
			this.cwd = config.cwd
			const mapEvent = createEventMapper()
			created.session.subscribe((event) => {
				for (const mapped of mapEvent(event)) {
					this.send({ type: 'event', kind: mapped.kind, seq: this.seq++, payload: mapped.payload })
				}
			})
			// init 成功仅回 ready 帧，不再发送冗余的 result(req_id: 'init', ok: true)
			this.send({
				type: 'ready',
				pid: this.pid,
				pi_version: this.piVersion,
				session_file: created.sessionFile,
				pi_session_id: created.piSessionId,
			})
		} catch (error) {
			// init 失败时先回传错误原因再 exit(1)，供父进程 waitReady 透传给控制面
			this.send({ type: 'result', req_id: 'init', ok: false, error: (error as Error).message })
			this.exit(1)
		}
	}

	private handlePrompt(frame: Extract<DownFrame, { type: 'prompt' }>): void {
		if (!this.session) {
			this.send({ type: 'result', req_id: frame.req_id, ok: false, error: 'session not initialized' })
			return
		}
		const session = this.session
		const behavior = frame.behavior === 'steer' ? 'steer' : frame.behavior === 'follow_up' ? 'followUp' : undefined
		// 每个 prompt 独立登记到 Set，防止并发 steer / follow_up 时先结束的任务误清空在途状态
		const task = this.preparePromptPayload(frame.text, frame.attachments)
			.then(({ text, images }) =>
				session.prompt(text, {
					streamingBehavior: behavior,
					...(images.length > 0 ? { images } : {}),
				}),
			)
			.then(() => {
				this.send({ type: 'result', req_id: frame.req_id, ok: true })
			})
			.catch((error: Error) => {
				this.send({ type: 'event', kind: 'error', seq: this.seq++, payload: { message: error.message, retryable: false } })
				this.send({ type: 'result', req_id: frame.req_id, ok: false, error: error.message })
			})
			.finally(() => {
				this.activePrompts.delete(task)
			})
		this.activePrompts.add(task)
	}

	private async preparePromptPayload(
		rawText: string,
		attachments?: readonly MessageAttachment[],
	): Promise<{ text: string; images: PromptImageInput[] }> {
		if (!attachments || attachments.length === 0) {
			return { text: rawText, images: [] }
		}

		const validAttachments: MessageAttachment[] = []
		const images: PromptImageInput[] = []
		const hints: string[] = []
		const allowImages = Boolean(this.session?.supportsImageInput?.())

		let realCwd = ''
		if (this.cwd) {
			try {
				realCwd = await realpath(this.cwd)
			} catch {
				realCwd = resolve(this.cwd)
			}
		}

		for (const item of attachments) {
			if (!isValidAttachmentPath(item.path)) {
				continue
			}
			validAttachments.push(item)

			if (!allowImages || item.kind !== 'image' || !realCwd) {
				continue
			}
			if (images.length >= MAX_PROMPT_IMAGES) {
				continue
			}

			try {
				const absTarget = resolve(realCwd, item.path)
				const realTarget = await realpath(absTarget)
				if (!realTarget.startsWith(realCwd + sep)) {
					hints.push(`[附件读取跳过: ${item.name} 路径越界]`)
					continue
				}
				const info = await stat(realTarget)
				if (!info.isFile()) {
					hints.push(`[附件读取跳过: ${item.name} 不是普通文件]`)
					continue
				}
				if (info.size > MAX_PROMPT_IMAGE_BYTES) {
					hints.push(`[图片附件超过 ${MAX_PROMPT_IMAGE_BYTES} 字节上限，未作为视觉输入附带: ${item.name}]`)
					continue
				}
				const buf = await readFile(realTarget)
				images.push({
					type: 'image',
					data: buf.toString('base64'),
					mimeType: item.mime,
				})
			} catch {
				hints.push(`[图片附件读取失败或已被移除: ${item.name} (${item.path})]`)
			}
		}

		const baseText = hints.length > 0
			? (rawText ? `${rawText}\n\n${hints.join('\n')}` : hints.join('\n'))
			: rawText
		return {
			text: formatPromptWithAttachments(baseText, validAttachments),
			images,
		}
	}

	private async handleSetModel(frame: Extract<DownFrame, { type: 'set_model' }>): Promise<void> {
		if (!this.session) {
			this.send({ type: 'result', req_id: frame.req_id, ok: false, error: 'session not initialized' })
			return
		}
		// 只要仍有在途 prompt 就拒绝切模型，避免单轮对话内前后模型不一致
		if (this.activePrompts.size > 0) {
			this.send({ type: 'result', req_id: frame.req_id, ok: false, error: 'cannot switch model while a turn is running' })
			return
		}
		try {
			await this.session.switchModel(frame.model_config)
			this.send({ type: 'result', req_id: frame.req_id, ok: true })
		} catch (error) {
			this.send({ type: 'result', req_id: frame.req_id, ok: false, error: (error as Error).message })
		}
	}

	private handleSetPermission(frame: Extract<DownFrame, { type: 'set_permission' }>): void {
		if (!this.session || !this.permissionRuntime) {
			this.send({ type: 'result', req_id: frame.req_id, ok: false, error: 'session not initialized' })
			return
		}
		if (this.activePrompts.size > 0) {
			this.send({ type: 'result', req_id: frame.req_id, ok: false, error: 'cannot switch permission while a turn is running' })
			return
		}
		this.permissionRuntime.setConfig(frame.permission_config)
		this.send({ type: 'result', req_id: frame.req_id, ok: true })
	}

	private handleApprovalResponse(frame: Extract<DownFrame, { type: 'approval_response' }>): void {
		if (!this.session || !this.permissionRuntime) {
			this.send({ type: 'result', req_id: frame.req_id, ok: false, error: 'session not initialized' })
			return
		}
		const resolved = this.permissionRuntime.resolveApproval(frame.approval_id, frame.outcome)
		if (!resolved) {
			this.send({ type: 'result', req_id: frame.req_id, ok: false, error: 'approval request not found or already resolved' })
			return
		}
		this.send({ type: 'result', req_id: frame.req_id, ok: true })
	}

	private async handleAbort(reqId: string): Promise<void> {
		if (!this.session) {
			this.send({ type: 'result', req_id: reqId, ok: false, error: 'session not initialized' })
			return
		}
		// 先解除所有挂起审批，确保点击停止生成时不会卡死在 tool_call Promise 上
		this.permissionRuntime?.cancelAll('cancelled')
		await this.session.abort().catch(() => undefined)
		this.send({ type: 'result', req_id: reqId, ok: true })
	}

	private async handleShutdown(reqId: string): Promise<void> {
		// 先解除挂起审批再等待进行中的 prompt 收尾
		this.permissionRuntime?.cancelAll('cancelled')
		await Promise.allSettled([...this.activePrompts])
		this.session?.dispose()
		this.session = null
		this.permissionRuntime = null
		this.send({ type: 'result', req_id: reqId, ok: true })
		this.exit(0)
	}
}
