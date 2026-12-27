import type { Kysely } from 'kysely'
import { sql } from 'kysely'

export async function up(db: Kysely<unknown>): Promise<void> {
	await sql`
    CREATE TABLE model_providers (
      id BIGINT UNSIGNED NOT NULL,
      code VARCHAR(64) NOT NULL,
      name VARCHAR(128) NOT NULL,
      api VARCHAR(64) NOT NULL DEFAULT 'openai-completions',
      base_url VARCHAR(512) NULL,
      api_key_enc VARBINARY(1024) NULL,
      headers_json JSON NULL,
      enabled TINYINT(1) NOT NULL DEFAULT 1,
      sort_order INT NOT NULL DEFAULT 0,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uk_model_providers_code (code)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `.execute(db)

	await sql`
    CREATE TABLE models (
      id BIGINT UNSIGNED NOT NULL,
      provider_id BIGINT UNSIGNED NOT NULL,
      model_id VARCHAR(128) NOT NULL,
      display_name VARCHAR(128) NOT NULL,
      description VARCHAR(512) NULL,
      api VARCHAR(64) NULL,
      reasoning TINYINT(1) NOT NULL DEFAULT 0,
      default_thinking VARCHAR(32) NULL,
      context_window INT NOT NULL DEFAULT 128000,
      max_tokens INT NOT NULL DEFAULT 8192,
      input_modalities_json JSON NULL,
      cost_json JSON NULL,
      compat_json JSON NULL,
      is_default TINYINT(1) NOT NULL DEFAULT 0,
      enabled TINYINT(1) NOT NULL DEFAULT 1,
      sort_order INT NOT NULL DEFAULT 0,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uk_models_provider_model (provider_id, model_id),
      KEY idx_models_enabled_sort (enabled, sort_order),
      CONSTRAINT fk_models_provider
        FOREIGN KEY (provider_id) REFERENCES model_providers (id) ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `.execute(db)

	await sql`
    ALTER TABLE sessions
      ADD COLUMN model_id BIGINT UNSIGNED NULL AFTER status,
      ADD KEY idx_sessions_model_id (model_id),
      ADD CONSTRAINT fk_sessions_model
        FOREIGN KEY (model_id) REFERENCES models (id) ON DELETE SET NULL
  `.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
	await sql`
    ALTER TABLE sessions
      DROP FOREIGN KEY fk_sessions_model,
      DROP KEY idx_sessions_model_id,
      DROP COLUMN model_id
  `.execute(db)

	await sql`DROP TABLE IF EXISTS models`.execute(db)
	await sql`DROP TABLE IF EXISTS model_providers`.execute(db)
}
