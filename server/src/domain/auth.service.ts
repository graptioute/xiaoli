import type { UserRole, UserRow } from "../store/schema.ts";
import type { AppDb } from "../store/db.ts";
import type { ServerConfig } from "../config.ts";
import type { LoginGuard } from "../auth/guard/LoginGuard.ts";
import {
  findUserById,
  findUserByUsername,
  updateLastLogin,
  updatePasswordAndBumpVersion,
} from "../store/repositories/users.repo.ts";
import { hashPassword, validatePasswordPolicy, verifyPassword } from "../auth/password.ts";
import { Errors } from "../lib/errors.ts";
import { uuidv7 } from "../lib/id.ts";
import { randomToken, sha256Hex } from "../lib/crypto.ts";
import { signAccessToken, verifyAccessToken } from "../auth/jwt.ts";
import type { RedisAuthTokenStore } from "../store/repositories/auth-token.redis.ts";

export type AuthUser = {
  userId: string;
  role: UserRole;
  familyId: string;
  jti: string;
  exp: number;
};

export type PublicUser = {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  mustChangePassword: boolean;
};

export type TokenPair = {
  accessToken: string;
  refreshToken: string;
};

function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    mustChangePassword: row.must_change_password === 1,
  };
}

export class AuthService {
  private readonly guard: LoginGuard;
  private readonly db: AppDb;
  private readonly config: ServerConfig["auth"];
  private readonly tokenStore: RedisAuthTokenStore;

  constructor(
    db: AppDb,
    tokenStore: RedisAuthTokenStore,
    guard: LoginGuard,
    authConfig: ServerConfig["auth"],
  ) {
    this.db = db;
    this.tokenStore = tokenStore;
    this.guard = guard;
    this.config = authConfig;
  }

  async invalidateUserCache(userId: string): Promise<void> {
    await this.tokenStore.invalidateUserAuthState(userId);
  }

  async login(input: {
    username: string;
    password: string;
    ip: string;
    userAgent: string | null;
  }): Promise<{ user: PublicUser; tokens: TokenPair }> {
    const username = input.username.trim().toLowerCase();
    await this.guard.assertAllowed(input.ip, username);

    const user = await findUserByUsername(this.db, username);
    if (!user || !(await verifyPassword(input.password, user.password_hash))) {
      await this.guard.recordFailure(input.ip, username);
      throw Errors.unauthorized("Invalid username or password");
    }

    if (user.disabled === 1) {
      throw Errors.forbidden("Account is disabled");
    }

    await this.guard.reset(input.ip, username);
    const now = new Date();
    const familyId = uuidv7();
    await updateLastLogin(this.db, user.id, now);
    const tokens = await this.issuePair(user, familyId, input.ip, input.userAgent);

    await this.tokenStore.setUserAuthState(user.id, {
      disabled: false,
      tokenVersion: user.token_version,
    });
    return { user: toPublicUser(user), tokens };
  }

  async refresh(input: {
    rawRefreshToken: string | undefined;
    ip: string;
    userAgent: string | null;
  }): Promise<{ user: PublicUser; tokens: TokenPair }> {
    if (!input.rawRefreshToken) {
      throw Errors.unauthorized("Missing refresh token");
    }

    const oldHashHex = sha256Hex(input.rawRefreshToken);
    const record = await this.tokenStore.getRefreshToken(oldHashHex);
    if (!record) {
      throw Errors.unauthorized("Invalid refresh token");
    }

    const user = await findUserById(this.db, record.userId);
    if (!user || user.disabled === 1) {
      await this.tokenStore.revokeFamily(record.familyId, this.config.refreshTtlSec);
      throw Errors.unauthorized("Account unavailable");
    }

    const newRefreshToken = randomToken(32);
    const newHashHex = sha256Hex(newRefreshToken);
    const result = await this.tokenStore.rotateRefreshToken({
      oldHashHex,
      newHashHex,
      familyId: record.familyId,
      expectedTokenVersion: user.token_version,
      ttlSec: this.config.refreshTtlSec,
      newRecord: {
        id: uuidv7(),
        userId: user.id,
        familyId: record.familyId,
        tokenVersion: user.token_version,
        status: "active",
        ip: input.ip,
        userAgent: input.userAgent ? input.userAgent.slice(0, 512) : null,
        createdAt: Date.now(),
      },
    });

    if (result !== "OK") {
      throw Errors.unauthorized(
        result === "REUSE_DETECTED"
          ? "Refresh token reuse detected"
          : "Refresh token expired or revoked",
      );
    }

    const accessToken = await signAccessToken(
      {
        userId: user.id,
        role: user.role,
        tokenVersion: user.token_version,
        familyId: record.familyId,
        jti: uuidv7(),
        ttlSec: this.config.accessTtlSec,
      },
      this.config.jwtSecret,
    );

    await this.tokenStore.setUserAuthState(user.id, {
      disabled: false,
      tokenVersion: user.token_version,
    });
    return {
      user: toPublicUser(user),
      tokens: { accessToken, refreshToken: newRefreshToken },
    };
  }

  async logout(input: { rawRefreshToken: string | undefined; auth: AuthUser | null }): Promise<void> {
    if (input.auth) {
      await this.tokenStore.revokeAccessJti(input.auth.jti, input.auth.exp);
      await this.tokenStore.revokeFamily(input.auth.familyId, this.config.refreshTtlSec);
      return;
    }

    if (input.rawRefreshToken) {
      const record = await this.tokenStore.getRefreshToken(sha256Hex(input.rawRefreshToken));
      if (record) {
        await this.tokenStore.revokeFamily(record.familyId, this.config.refreshTtlSec);
      }
    }
  }

  async getMe(userId: string): Promise<PublicUser> {
    const user = await findUserById(this.db, userId);
    if (!user || user.disabled === 1) {
      throw Errors.unauthorized("Account unavailable");
    }

    return toPublicUser(user);
  }

  async changePassword(input: {
    userId: string;
    currentPassword: string;
    newPassword: string;
    ip: string;
    userAgent: string | null;
  }): Promise<{ user: PublicUser; tokens: TokenPair }> {
    validatePasswordPolicy(input.newPassword);
    const user = await findUserById(this.db, input.userId);

    if (!user || user.disabled === 1) {
      throw Errors.unauthorized("Account unavailable");
    }

    if (!(await verifyPassword(input.currentPassword, user.password_hash))) {
      throw Errors.unauthorized("Current password is incorrect");
    }

    const newHash = await hashPassword(input.newPassword);
    const nextVersion = await updatePasswordAndBumpVersion(this.db, user.id, newHash);
    const updatedUser: UserRow = { ...user, token_version: nextVersion, must_change_password: 0 };
    const tokens = await this.issuePair(updatedUser, uuidv7(), input.ip, input.userAgent);

    await this.tokenStore.setUserAuthState(user.id, {
      disabled: false,
      tokenVersion: nextVersion,
    });
    return {
      user: toPublicUser(updatedUser),
      tokens,
    };
  }

  async authenticateAccessToken(rawToken: string): Promise<AuthUser | null> {
    const claims = await verifyAccessToken(rawToken, this.config.jwtSecret);
    if (!claims) {
      return null;
    }

    if (await this.tokenStore.isAccessJtiRevoked(claims.jti)) {
      return null;
    }

    let state = await this.tokenStore.getUserAuthState(claims.sub);
    if (!state) {
      const row = await findUserById(this.db, claims.sub);
      if (!row) {
        return null;
      }
      state = { disabled: row.disabled === 1, tokenVersion: row.token_version };
      await this.tokenStore.setUserAuthState(claims.sub, state);
    }

    if (state.disabled || state.tokenVersion !== claims.ver) {
      return null;
    }

    return {
      userId: claims.sub,
      role: claims.role,
      familyId: claims.sid,
      jti: claims.jti,
      exp: claims.exp,
    };
  }

  private async issuePair(
    user: UserRow,
    familyId: string,
    ip: string,
    userAgent: string | null,
  ): Promise<TokenPair> {
    const refreshToken = randomToken(32);
    await this.tokenStore.saveRefreshToken(
      sha256Hex(refreshToken),
      {
        id: uuidv7(),
        userId: user.id,
        familyId,
        tokenVersion: user.token_version,
        status: "active",
        ip,
        userAgent: userAgent ? userAgent.slice(0, 512) : null,
        createdAt: Date.now(),
      },
      this.config.refreshTtlSec,
    );

    const accessToken = await signAccessToken(
      {
        userId: user.id,
        role: user.role,
        tokenVersion: user.token_version,
        familyId,
        jti: uuidv7(),
        ttlSec: this.config.accessTtlSec,
      },
      this.config.jwtSecret,
    );

    return { accessToken, refreshToken };
  }
}
