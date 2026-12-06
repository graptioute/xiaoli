import { randomBytes } from "node:crypto";
import { hashPassword, validatePasswordPolicy } from "../auth/password.ts";
import { loadConfig } from "../config.ts";
import { uuidv7 } from "../lib/id.ts";
import { createDb, withTransaction } from "../store/db.ts";
import { createUser, findUserByUsername } from "../store/repositories/users.repo.ts";

const [usernameArg, passwordArg, displayNameArg] = process.argv.slice(2);
if (!usernameArg || !passwordArg) {
  console.error("Usage: node src/scripts/create-admin.ts <username> <password> [displayName]");
  process.exit(1);
}

const username = usernameArg.trim().toLowerCase();
const displayName = displayNameArg?.trim() || username;
validatePasswordPolicy(passwordArg);

const config = loadConfig();
const db = createDb(config.databaseUrl, 2);

try {
  const existing = await findUserByUsername(db, username);
  if (existing) {
    console.error(`[create-admin] user already exists: ${username}`);
    process.exit(1);
  }

  const id = uuidv7();
  const passwordHash = await hashPassword(passwordArg);
  const osUser = `xiaoli-u-${randomBytes(4).toString("hex")}`;

  await withTransaction(db, async (trx) => {
    await createUser(trx, {
      id,
      username,
      display_name: displayName,
      role: "admin",
      password_hash: passwordHash,
      must_change_password: 0,
      os_user: osUser,
      uid: null,
      gid: null,
      created_at: new Date(),
      last_login_at: null,
    });
  });

  console.log(`[create-admin] created admin ${username} (id=${id}, os_user=${osUser})`);
} finally {
  await db.destroy();
}
