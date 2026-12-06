import { sql } from "kysely";
import type { DbExecutor } from "../db.ts";
import type { NewUser, UserRow } from "../schema.ts";

export async function findUserByUsername(db: DbExecutor, username: string): Promise<UserRow | undefined> {
  return db
    .selectFrom("users")
    .selectAll()
    .where("username", "=", username.toLowerCase())
    .executeTakeFirst();
}

export async function findUserById(db: DbExecutor, id: string): Promise<UserRow | undefined> {
  return db.selectFrom("users").selectAll().where("id", "=", id).executeTakeFirst();
}

export async function createUser(db: DbExecutor, user: NewUser): Promise<void> {
  await db.insertInto("users").values(user).execute();
  await db
    .insertInto("user_identities")
    .values({
      user_id: user.id,
      issuer: "local",
      subject: user.username.toLowerCase(),
      created_at: user.created_at,
    })
    .execute();
}

export async function updateLastLogin(db: DbExecutor, userId: string, at: Date): Promise<void> {
  await db.updateTable("users").set({ last_login_at: at }).where("id", "=", userId).execute();
}

export async function updatePasswordAndBumpVersion(
  db: DbExecutor,
  userId: string,
  passwordHash: string,
): Promise<number> {
  await db
    .updateTable("users")
    .set({
      password_hash: passwordHash,
      must_change_password: 0,
      token_version: sql`token_version + 1`,
    })
    .where("id", "=", userId)
    .execute();

  const row = await db
    .selectFrom("users")
    .select("token_version")
    .where("id", "=", userId)
    .executeTakeFirstOrThrow();

  return row.token_version;
}
