import { Migrator } from "kysely/migration";
import type { Migration, MigrationProvider, MigrationResult } from "kysely/migration";
import type { AppDb } from "./db.ts";
import * as m0001 from "./migrations/0001_users_auth.ts";

const migrations: Record<string, Migration> = {
  "0001_users_auth": m0001,
};

const staticProvider: MigrationProvider = {
  async getMigrations() {
    return migrations;
  },
};

export async function migrateToLatest(db: AppDb): Promise<MigrationResult[]> {
  const migrator = new Migrator({
    db,
    provider: staticProvider,
  });

  const { error, results } = await migrator.migrateToLatest();
  if (error) {
    throw error;
  }
  return results ?? [];
}
