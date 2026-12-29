import type { Kysely } from 'kysely'
import { sql } from 'kysely'

export async function up(db: Kysely<unknown>): Promise<void> {
	await sql`
    ALTER TABLE sessions
      ADD COLUMN permission_preset VARCHAR(32) NOT NULL DEFAULT 'workspace-write' AFTER thinking,
      ADD COLUMN sandbox_mode VARCHAR(32) NOT NULL DEFAULT 'workspace-write' AFTER permission_preset,
      ADD COLUMN approval_policy VARCHAR(16) NOT NULL DEFAULT 'ask' AFTER sandbox_mode
  `.execute(db)

	await sql`
    CREATE TABLE approval_events (
      id BIGINT UNSIGNED NOT NULL,
      approval_id VARCHAR(64) NOT NULL,
      session_id BIGINT UNSIGNED NOT NULL,
      user_id BIGINT UNSIGNED NOT NULL,
      tool_name VARCHAR(64) NOT NULL,
      tool_call_id VARCHAR(128) NOT NULL,
      requested_mode VARCHAR(32) NULL,
      args_summary_json JSON NULL,
      reason TEXT NULL,
      outcome VARCHAR(16) NOT NULL DEFAULT 'pending',
      created_at DATETIME(3) NOT NULL,
      decided_at DATETIME(3) NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uk_approval_events_approval_id (approval_id),
      KEY idx_approval_events_session_created (session_id, created_at),
      KEY idx_approval_events_user_created (user_id, created_at),
      CONSTRAINT fk_approval_events_session
        FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT,
      CONSTRAINT fk_approval_events_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
	await sql`DROP TABLE IF EXISTS approval_events`.execute(db)
	await sql`
    ALTER TABLE sessions
      DROP COLUMN approval_policy,
      DROP COLUMN sandbox_mode,
      DROP COLUMN permission_preset
  `.execute(db)
}
