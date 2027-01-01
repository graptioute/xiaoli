import { deriveMasterKey } from './lib/crypto.ts'
import { MAX_NODE_ID } from './lib/snowflake.ts'

export type ServerConfig = {
	env: 'development' | 'production' | 'test',
	host: string,
	port: number,
	logLevel: string,

	databaseUrl: string,

	databaseMigrateUrl: string,

	dbPoolLimit: number,

	/** Snowflake 节点号（0–1023），多实例部署时每个实例必须唯一 */
	nodeId: number,

	agentUrl: string,

	agentJoinToken: string | null,

	redisUrl: string,

	masterKey: Buffer,

	uploads: {
		maxFileBytes: number,
		maxImageBytes: number,
		maxAttachmentsPerMessage: number,
		maxImagesPerMessage: number
	},

	auth: {
		jwtSecret: string,
		accessTtlSec: number,
		refreshTtlSec: number,
		accessCookieName: string,
		refreshCookieName: string,
		cookieSecure: boolean,
		allowedOrigins: string[]
	}
}


function parseNumber(raw: string | undefined, fallback: number, name: string) {
	if (raw === undefined || raw === '') {
		return fallback
	}

	const value = Number(raw)
	if (!Number.isFinite(value) || value <= 0) {
		throw new Error(`invalid numeric env ${name}: ${raw}`)
	}

	return value
}

function parseNodeId(raw: string | undefined): number {
	if (raw === undefined || raw === '') {
		return 0
	}

	const value = Number(raw)
	if (!Number.isInteger(value) || value < 0 || value > MAX_NODE_ID) {
		throw new Error(`invalid XIAOLI_NODE_ID: ${raw} (expected integer 0-${MAX_NODE_ID})`)
	}

	return value
}


export function loadConfig(): ServerConfig {
	const rawEnv = process.env.NODE_ENV ?? 'development'
	const env = (rawEnv === 'production' || rawEnv === 'test') ? rawEnv : 'development'

	const jwtSecret = process.env.XIAOLI_JWT_SECRET ?? (env === 'production' ? '' : 'dev-only-jwt-secret-change-me-32bytes!')

	if (jwtSecret.length < 32) {
		throw new Error('XIAOLI_JWT_SECRET must be at least 32 characters')
	}

	const rawMasterKey = process.env.XIAOLI_MASTER_KEY ?? (env === 'production' ? '' : 'dev-only-master-key-change-me-32bytes!')

	if (rawMasterKey.length < 32) {
		throw new Error('XIAOLI_MASTER_KEY must be at least 32 characters')
	}

	const rawOrigins = process.env.XIAOLI_ALLOWED_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173'

	return {
		env,
		host: process.env.XIAOLI_HOST ?? '127.0.0.1',
		port: parseNumber(process.env.XIAOLI_PORT, 3000, 'XIAOLI_PORT'),
		logLevel: process.env.XIAOLI_LOG_LEVEL ?? (env === 'test' ? 'silent' : 'info'),
		databaseUrl: process.env.DATABASE_URL ?? 'mysql://xiaoli_app:devpassword@127.0.0.1:3306/xiaoli?allowPublicKeyRetrieval=true',
		agentUrl: process.env.XIAOLI_AGENT_URL ?? 'http://127.0.0.1:7000',
		agentJoinToken: process.env.XIAOLI_JOIN_TOKEN ?? null,
		databaseMigrateUrl: process.env.DATABASE_MIGRATE_URL ?? 'mysql://xiaoli_migrate:devpassword@127.0.0.1:3306/xiaoli?allowPublicKeyRetrieval=true',
		dbPoolLimit: parseNumber(process.env.XIAOLI_DB_POOL_LIMIT, 10, 'XIAOLI_DB_POOL_LIMIT'),
		nodeId: parseNodeId(process.env.XIAOLI_NODE_ID),
		redisUrl: process.env.REDIS_URL ?? process.env.XIAOLI_REDIS_URL ?? 'redis://127.0.0.1:6379',
		masterKey: deriveMasterKey(rawMasterKey),
		uploads: {
			maxFileBytes: parseNumber(process.env.XIAOLI_UPLOAD_MAX_FILE_BYTES, 20 * 1024 * 1024, 'XIAOLI_UPLOAD_MAX_FILE_BYTES'),
			maxImageBytes: parseNumber(process.env.XIAOLI_UPLOAD_MAX_IMAGE_BYTES, 10 * 1024 * 1024, 'XIAOLI_UPLOAD_MAX_IMAGE_BYTES'),
			maxAttachmentsPerMessage: parseNumber(process.env.XIAOLI_UPLOAD_MAX_ATTACHMENTS, 10, 'XIAOLI_UPLOAD_MAX_ATTACHMENTS'),
			maxImagesPerMessage: parseNumber(process.env.XIAOLI_UPLOAD_MAX_IMAGES, 5, 'XIAOLI_UPLOAD_MAX_IMAGES')
		},
		auth: {
			jwtSecret,
			accessTtlSec: parseNumber(process.env.XIAOLI_JWT_ACCESS_TTL_SEC, 15 * 60, 'XIAOLI_JWT_ACCESS_TTL_SEC'),
			refreshTtlSec: parseNumber(process.env.XIAOLI_JWT_REFRESH_TTL_SEC, 7 * 24 * 3600, 'XIAOLI_JWT_REFRESH_TTL_SEC'),
			accessCookieName: 'xiaoli_access',
			refreshCookieName: 'xiaoli_refresh',
			cookieSecure: process.env.XIAOLI_COOKIE_SECURE ? process.env.XIAOLI_COOKIE_SECURE === 'true' : env === 'production',
			allowedOrigins: rawOrigins.split(',').map(s => s.trim()).filter(Boolean)
		}
	}
}
