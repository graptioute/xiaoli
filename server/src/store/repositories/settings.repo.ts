import type { DbExecutor } from '../db.ts'

function parseJsonValue<T>(raw: unknown): T | null {
	if (raw === null || raw === undefined) {
		return null
	}
	if (typeof raw === 'string') {
		try {
			return JSON.parse(raw) as T
		} catch {
			return null
		}
	}
	return raw as T
}

export async function getSetting<T>(
	db: DbExecutor,
	key: string
): Promise<{ value: T; updatedAt: Date } | null> {
	const row = await db
		.selectFrom('settings')
		.select(['value_json', 'updated_at'])
		.where('key', '=', key)
		.executeTakeFirst()
	if (!row) {
		return null
	}
	const value = parseJsonValue<T>(row.value_json)
	if (value === null) {
		return null
	}
	return { value, updatedAt: row.updated_at }
}

export async function upsertSetting(
	db: DbExecutor,
	key: string,
	value: unknown,
	updatedAt: Date
): Promise<void> {
	const json = JSON.stringify(value)
	await db
		.insertInto('settings')
		.values({
			key,
			value_json: json,
			updated_at: updatedAt
		})
		.onDuplicateKeyUpdate({
			value_json: json,
			updated_at: updatedAt
		})
		.execute()
}
