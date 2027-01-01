// Worker Agent 配置：环境变量与固定路径

function required(name: string): string {
	const value = process.env[name]
	if (!value) {
		throw new Error(`missing required environment variable: ${name}`)
	}
	return value
}

/** Worker Agent 运行期配置，启动时读取一次 */
export type AgentConfig = {
	/** HTTP/WS 监听地址，控制面从这里连入 */
	listen: string;
	/** 单文件上传大小上限（字节） */
	maxUploadBytes: number;
	/** 全局同时运行的会话进程上限 */
	maxSessions: number;
	/** 控制面用于鉴权的静态 token；为空表示不校验（仅 direct 开发模式允许） */
	joinToken: string | null;
	/** 用户根目录，所有用户路径必须落在这下面 */
	usersRoot: string;
	/** 共享 skills 与模板目录 */
	sharedRoot: string;
	/** Worker 服务器对外广播的地址，写进 snapshot 供控制面显示 */
	advertise: string;
	/** 默认模型配置（支持 DeepSeek 等 OpenAI / Anthropic 兼容提供商） */
	defaultModel: {
		provider: string;
		model: string;
		api: string | null;
		baseUrl: string | null;
		apiKey: string | null;
		maxTokens: number | null;
	};
};

function parseOptionalPositiveInt(raw: string | undefined): number | null {
	if (!raw) {
		return null
	}
	const n = Number(raw)
	if (!Number.isFinite(n) || n <= 0) {
		return null
	}
	return Math.floor(n)
}

/**
 * 从环境变量读取配置。
 * 生产必须设置 XIAOLI_JOIN_TOKEN，direct 开发模式下允许缺省。
 */
export function loadConfig(): AgentConfig {
	const mode = process.env.XIAOLI_WORKER_MODE ?? 'direct'
	const token = process.env.XIAOLI_JOIN_TOKEN ?? null
	if (mode === 'sudo' && !token) {
		throw new Error('XIAOLI_JOIN_TOKEN is required when XIAOLI_WORKER_MODE=sudo')
	}

	return {
		listen: process.env.XIAOLI_AGENT_LISTEN ?? '0.0.0.0:7000',
		maxUploadBytes: parseOptionalPositiveInt(process.env.XIAOLI_UPLOAD_MAX_FILE_BYTES) ?? 20 * 1024 * 1024,
		maxSessions: Number(process.env.XIAOLI_MAX_SESSIONS ?? 50),
		joinToken: token,
		usersRoot: process.env.XIAOLI_USERS_ROOT ?? '/srv/xiaoli/users',
		sharedRoot: process.env.XIAOLI_SHARED_ROOT ?? '/srv/xiaoli/shared',
		advertise: process.env.XIAOLI_AGENT_ADVERTISE ?? '127.0.0.1:7000',
		defaultModel: {
			provider: process.env.XIAOLI_MODEL_PROVIDER ?? 'deepseek',
			model: process.env.XIAOLI_MODEL_ID ?? 'deepseek-flash',
			api: process.env.XIAOLI_MODEL_API ?? 'anthropic-messages',
			baseUrl: process.env.XIAOLI_MODEL_BASE_URL ?? 'https://api.deepseek.com/anthropic',
			apiKey: process.env.XIAOLI_MODEL_API_KEY ?? process.env.DEEPSEEK_API_KEY ?? null,
			maxTokens: parseOptionalPositiveInt(process.env.XIAOLI_MODEL_MAX_TOKENS),
		},
	}
}

/** 读取必填项，供需要显式配置的部署形态使用 */
export {required}
