import type { Kysely } from 'kysely'
import { sql } from 'kysely'

export async function up(db: Kysely<unknown>): Promise<void> {
	await sql`
    CREATE TABLE users (
      id BIGINT UNSIGNED NOT NULL,
      username VARCHAR(64) NOT NULL,
      display_name VARCHAR(128) NOT NULL,
      role VARCHAR(16) NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      must_change_password TINYINT(1) NOT NULL DEFAULT 1,
      token_version INT NOT NULL DEFAULT 0,
      os_user VARCHAR(64) NOT NULL,
      uid INT UNSIGNED NULL,
      gid INT UNSIGNED NULL,
      disabled TINYINT(1) NOT NULL DEFAULT 0,
      created_at DATETIME(3) NOT NULL,
      last_login_at DATETIME(3) NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uk_users_username (username),
      UNIQUE KEY uk_users_os_user (os_user),
      UNIQUE KEY uk_users_uid (uid)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `.execute(db)

	await sql`
    CREATE TABLE user_identities (
      user_id BIGINT UNSIGNED NOT NULL,
      issuer VARCHAR(128) NOT NULL,
      subject VARCHAR(255) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      PRIMARY KEY (issuer, subject),
      KEY idx_user_identities_user_id (user_id),
      CONSTRAINT fk_user_identities_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `.execute(db)

	await sql`
    CREATE TABLE refresh_tokens (
      id BIGINT UNSIGNED NOT NULL,
      user_id BIGINT UNSIGNED NOT NULL,
      family_id BIGINT UNSIGNED NOT NULL,
      token_hash BINARY(32) NOT NULL,
      replaced_by_id BIGINT UNSIGNED NULL,
      expires_at DATETIME(3) NOT NULL,
      revoked_at DATETIME(3) NULL,
      ip VARCHAR(64) NULL,
      user_agent VARCHAR(512) NULL,
      created_at DATETIME(3) NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uk_refresh_tokens_hash (token_hash),
      KEY idx_refresh_tokens_user_id (user_id),
      KEY idx_refresh_tokens_family_id (family_id),
      KEY idx_refresh_tokens_expires_at (expires_at),
      CONSTRAINT fk_refresh_tokens_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
	await sql`DROP TABLE IF EXISTS refresh_tokens`.execute(db)
	await sql`DROP TABLE IF EXISTS user_identities`.execute(db)
	await sql`DROP TABLE IF EXISTS users`.execute(db)
}
