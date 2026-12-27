import type { Transaction } from 'kysely'
import { Kysely, MysqlDialect, sql } from 'kysely'
import { createPool } from 'mysql2'
import type { Database } from './schema.ts'

export type AppDb = Kysely<Database>;
export type DbExecutor = Kysely<Database> | Transaction<Database>;

export function createDb(databaseUrl: string, connectionLimit = 10) {
	const url = new URL(databaseUrl)
	const database = url.pathname.replace(/^\//, '')
	if (!database) {
		throw new Error('DATABASE_URL is missing database name')
	}

	const sslParam = url.searchParams.get('ssl')
	const ssl =
		sslParam === 'true' || sslParam === 'required'
			? { rejectUnauthorized: true }
			: sslParam === 'insecure'
				? { rejectUnauthorized: false }
				: undefined
	const allowPublicKeyRetrieval = url.searchParams.get('allowPublicKeyRetrieval') === 'true'

	const pool = createPool({
		host: url.hostname,
		port: url.port ? Number(url.port) : 3306,
		user: decodeURIComponent(url.username),
		password: decodeURIComponent(url.password),
		database,
		waitForConnections: true,
		connectionLimit,
		queueLimit: 0,
		timezone: 'Z',
		charset: 'utf8mb4',
		// Snowflake ID 存为 BIGINT UNSIGNED，超出 JS Number 安全范围，统一以十进制字符串读出
		supportBigNumbers: true,
		bigNumberStrings: true,
		...(ssl ? { ssl } : {}),
		...(allowPublicKeyRetrieval ? { allowPublicKeyRetrieval: true } : {})
	})

	return new Kysely<Database>({
		dialect: new MysqlDialect({ pool })
	})
}

export async function pingDb(db: AppDb): Promise<void> {
	await sql`SELECT 1`.execute(db)
}


export async function withTransaction<T>(db: AppDb, fn: (trx: Transaction<Database>) => Promise<T>) {
	return db.transaction().execute(fn)
}
