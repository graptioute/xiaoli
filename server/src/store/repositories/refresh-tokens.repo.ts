import type { DbExecutor } from "../db.ts";
import type { NewRefreshTokenRow, RefreshTokenRow } from "../schema.ts";

export async function insertRefreshToken(db: DbExecutor, token: NewRefreshTokenRow): Promise<void> {
  await db.insertInto("refresh_tokens").values(token).execute();
}

export async function findRefreshTokenByHash(
  db: DbExecutor,
  tokenHash: Buffer,
): Promise<RefreshTokenRow | undefined> {
  return db
    .selectFrom("refresh_tokens")
    .selectAll()
    .where("token_hash", "=", tokenHash)
    .executeTakeFirst();
}

export async function markRefreshTokenReplaced(
  db: DbExecutor,
  id: string,
  replacedById: string,
  revokedAt: Date,
): Promise<void> {
  await db
    .updateTable("refresh_tokens")
    .set({ replaced_by_id: replacedById, revoked_at: revokedAt })
    .where("id", "=", id)
    .execute();
}

export async function revokeRefreshTokenFamily(
  db: DbExecutor,
  familyId: string,
  revokedAt: Date,
): Promise<void> {
  await db
    .updateTable("refresh_tokens")
    .set({ revoked_at: revokedAt })
    .where("family_id", "=", familyId)
    .where("revoked_at", "is", null)
    .execute();
}

export async function revokeAllUserRefreshTokens(
  db: DbExecutor,
  userId: string,
  revokedAt: Date,
): Promise<void> {
  await db
    .updateTable("refresh_tokens")
    .set({ revoked_at: revokedAt })
    .where("user_id", "=", userId)
    .where("revoked_at", "is", null)
    .execute();
}
