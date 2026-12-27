import { deriveMasterKey } from './lib/crypto.ts'

export type ServerConfig = {
	env: 'development' | 'production' | 'test',
	host: string,
	port: number,
	logLevel: string,

	databaseUrl: string,

	databaseMigrateUrl: string,

	dbPoolLimit: number,

	agentUrl: string,

	agentJoinToken: string | null,

	redisUrl: string,

	masterKey: Buffer,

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
		redisUrl: process.env.REDIS_URL ?? process.env.XIAOLI_REDIS_URL ?? 'redis://127.0.0.1:6379',
		masterKey: deriveMasterKey(rawMasterKey),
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
