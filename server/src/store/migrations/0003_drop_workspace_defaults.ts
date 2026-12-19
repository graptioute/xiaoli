import { sql } from "kysely";
import type { Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE workspaces
      DROP COLUMN default_model,
      DROP COLUMN default_thinking
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE workspaces
      ADD COLUMN default_model VARCHAR(128) NULL AFTER description,
      ADD COLUMN default_thinking VARCHAR(32) NULL AFTER default_model
  `.execute(db);
}
