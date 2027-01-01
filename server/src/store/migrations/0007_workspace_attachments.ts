import type { Kysely } from 'kysely'
import { sql } from 'kysely'

export async function up(db: Kysely<unknown>): Promise<void> {
	await sql`
    CREATE TABLE workspace_attachments (
      id BIGINT UNSIGNED NOT NULL,
      user_id BIGINT UNSIGNED NOT NULL,
      workspace_id BIGINT UNSIGNED NOT NULL,
      session_id BIGINT UNSIGNED NULL,
      original_name VARCHAR(255) NOT NULL,
      storage_path VARCHAR(512) NOT NULL,
      mime_type VARCHAR(128) NOT NULL,
      kind VARCHAR(16) NOT NULL,
      size_bytes BIGINT UNSIGNED NOT NULL,
      sha256 CHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      attached_at DATETIME(3) NULL,
      deleted_at DATETIME(3) NULL,
      PRIMARY KEY (id),
      KEY idx_workspace_attachments_ws_user_deleted (workspace_id, user_id, deleted_at),
      KEY idx_workspace_attachments_session (session_id),
      CONSTRAINT fk_workspace_attachments_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT fk_workspace_attachments_workspace
        FOREIGN KEY (workspace_id) REFERENCES workspaces (id) ON DELETE RESTRICT,
      CONSTRAINT fk_workspace_attachments_session
        FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
	await sql`DROP TABLE IF EXISTS workspace_attachments`.execute(db)
}
