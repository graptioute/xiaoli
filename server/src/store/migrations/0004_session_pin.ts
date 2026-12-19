import { sql } from "kysely";
import type { Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE sessions
      ADD COLUMN pinned_at DATETIME(3) NULL AFTER updated_at,
      ADD KEY idx_sessions_workspace_pinned_updated (workspace_id, pinned_at, updated_at)
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE sessions
      DROP KEY idx_sessions_workspace_pinned_updated,
      DROP COLUMN pinned_at
  `.execute(db);
}
