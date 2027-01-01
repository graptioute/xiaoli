import type { Migration, MigrationProvider, MigrationResult } from 'kysely/migration'
import { Migrator } from 'kysely/migration'
import type { AppDb } from './db.ts'
import * as m0001 from './migrations/0001_users_auth.ts'
import * as m0002 from './migrations/0002_workspaces_sessions.ts'
import * as m0003 from './migrations/0003_drop_workspace_defaults.ts'
import * as m0004 from './migrations/0004_session_pin.ts'
import * as m0005 from './migrations/0005_model_providers_and_models.ts'
import * as m0006 from './migrations/0006_session_permissions.ts'
import * as m0007 from './migrations/0007_workspace_attachments.ts'

const migrations: Record<string, Migration> = {
	'0001_users_auth': m0001,
	'0002_workspaces_sessions': m0002,
	'0003_drop_workspace_defaults': m0003,
	'0004_session_pin': m0004,
	'0005_model_providers_and_models': m0005,
	'0006_session_permissions': m0006,
	'0007_workspace_attachments': m0007
}

const staticProvider: MigrationProvider = {
	async getMigrations() {
		return migrations
	}
}

export async function migrateToLatest(db: AppDb): Promise<MigrationResult[]> {
	const migrator = new Migrator({
		db,
		provider: staticProvider
	})

	const { error, results } = await migrator.migrateToLatest()
	if (error) {
		throw error
	}
	return results ?? []
}
