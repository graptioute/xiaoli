import type { Kysely } from 'kysely'
import { sql } from 'kysely'

export async function up(db: Kysely<unknown>): Promise<void> {
	await sql`
    CREATE TABLE workspaces (
      id BIGINT UNSIGNED NOT NULL,
      user_id BIGINT UNSIGNED NOT NULL,
      name VARCHAR(128) NOT NULL,
      slug VARCHAR(128) NOT NULL,
      path VARCHAR(512) NOT NULL,
      description VARCHAR(512) NULL,
      default_model VARCHAR(128) NULL,
      default_thinking VARCHAR(32) NULL,
      settings_json JSON NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'active',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      archived_at DATETIME(3) NULL,
      deleted_at DATETIME(3) NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uk_workspaces_user_slug (user_id, slug),
      KEY idx_workspaces_user_status (user_id, status),
      CONSTRAINT fk_workspaces_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `.execute(db)

	await sql`
    CREATE TABLE sessions (
      id BIGINT UNSIGNED NOT NULL,
      user_id BIGINT UNSIGNED NOT NULL,
      workspace_id BIGINT UNSIGNED NOT NULL,
      title VARCHAR(255) NOT NULL,
      pi_session_id VARCHAR(128) NULL,
      session_file VARCHAR(512) NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'idle',
      model VARCHAR(128) NULL,
      thinking VARCHAR(32) NULL,
      last_run_at DATETIME(3) NULL,
      last_error TEXT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      archived_at DATETIME(3) NULL,
      PRIMARY KEY (id),
      KEY idx_sessions_workspace_updated (workspace_id, updated_at),
      KEY idx_sessions_user_status (user_id, status),
      CONSTRAINT fk_sessions_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT fk_sessions_workspace
        FOREIGN KEY (workspace_id) REFERENCES workspaces (id) ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `.execute(db)

	await sql`
    CREATE TABLE message_receipts (
      id BIGINT UNSIGNED NOT NULL,
      session_id BIGINT UNSIGNED NOT NULL,
      client_message_id VARCHAR(128) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uk_receipts_session_client (session_id, client_message_id),
      CONSTRAINT fk_receipts_session
        FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `.execute(db)

	await sql`
    CREATE TABLE worker_sessions (
      session_id BIGINT UNSIGNED NOT NULL,
      pid INT NOT NULL,
      state VARCHAR(16) NOT NULL,
      started_at DATETIME(3) NOT NULL,
      last_seen_at DATETIME(3) NOT NULL,
      lease_expires_at DATETIME(3) NOT NULL,
      PRIMARY KEY (session_id),
      CONSTRAINT fk_worker_sessions_session
        FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
	await sql`DROP TABLE IF EXISTS worker_sessions`.execute(db)
	await sql`DROP TABLE IF EXISTS message_receipts`.execute(db)
	await sql`DROP TABLE IF EXISTS sessions`.execute(db)
	await sql`DROP TABLE IF EXISTS workspaces`.execute(db)
}
