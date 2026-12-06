import type {UserRole, UserRow} from '../store/schema.ts'
import {type AppDb, type DbExecutor, withTransaction} from '../store/db.ts'
import type {ServerConfig} from '../config.ts'
import {LoginGuard} from '../auth/login-guard.ts'
import {
  findUserById,
  findUserByUsername,
  updateLastLogin,
  updatePasswordAndBumpVersion
} from '../store/repositories/users.repo.ts'
import {hashPassword, validatePasswordPolicy, verifyPassword} from '../auth/password.ts'
import {Errors} from '../lib/errors.ts'
import {uuidv7} from '../lib/id.ts'
import {randomToken, sha256} from '../lib/crypto.ts'
import {
  findRefreshTokenByHash,
  insertRefreshToken, markRefreshTokenReplaced, revokeAllUserRefreshTokens,
  revokeRefreshTokenFamily
} from '../store/repositories/refresh-tokens.repo.ts'
import {signAccessToken, verifyAccessToken} from '../auth/jwt.ts'

export type AuthUser = {
  userId: string,
  role: UserRole,
  familyId: string,
  jti: string,
  exp: number
}

export type PublicUser = {
  id: string,
  username: string,
  displayName: string,
  role: UserRole,
  mustChangePassword: boolean
}

export type TokenPair = {
  accessToken: string,
  refreshToken: string
}

type CachedAuthState = {
  disabled: boolean,
  tokenVersion: number
}

function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    mustChangePassword: row.must_change_password === 1
  }
}

export class AuthService {
  private readonly db: AppDb
  private readonly config: ServerConfig['auth']
  private readonly guard = new LoginGuard()
  private readonly userCache = new Map<string, CachedAuthState>()
  private readonly revokedJti = new Map<string, number>()

  constructor(db: AppDb, authConfig: ServerConfig['auth']) {
    this.db = db
    this.config = authConfig
  }

  invalidateUserCache(userId: string): void {
    this.userCache.delete(userId)
  }

  async login(input: {
    username: string,
    password: string,
    ip: string,
    userAgent: string | null
  }): Promise<{ user: PublicUser, tokens: TokenPair }> {
    const username = input.username.trim().toLowerCase()
    this.guard.assertAllowed(input.ip, username)

    const user = await findUserByUsername(this.db, username)
    if (!user || !(await verifyPassword(input.password, user.password_hash))) {
      this.guard.recordFailure(input.ip, username)
      throw Errors.unauthorized("Invalid username or password")
    }

    if (user.disabled === 1) {
      throw Errors.forbidden("Account is disabled")
    }

    this.guard.reset(input.ip, username)
    const now = new Date()
    const familyId = uuidv7()
    const tokens = await withTransaction(this.db, async (trx) => {
      await updateLastLogin(trx, user.id, now)
      return this.issuePair(trx, user, familyId,  input.ip, input.userAgent, now)
    })

    this.userCache.set(user.id, { disabled: false, tokenVersion: user.token_version })
    return { user: toPublicUser(user), tokens }
  }

  async refresh(input: {
    rawRefreshToken: string | undefined,
    ip: string,
    userAgent: string | null
  }) {
    if (!input.rawRefreshToken) {
      throw Errors.unauthorized("Missing refresh token")
    }

    const tokenHash = sha256(input.rawRefreshToken)
    const record = await findRefreshTokenByHash(this.db, tokenHash)
    if (!record) {
      throw Errors.unauthorized("Invalid refresh token")
    }

    const now = new Date()

    if (record.replaced_by_id !== null) {
      await revokeRefreshTokenFamily(this.db, record.family_id, now)
      throw Errors.unauthorized('Refresh token reuse detected')
    }
    if (record.revoked_at !== null || record.expires_at.getTime() <= now.getTime()) {
      throw Errors.unauthorized('Refresh token expired or revoked')
    }

    const user = await findUserById(this.db, record.user_id)
    if (!user || user.disabled === 1) {
      await revokeRefreshTokenFamily(this.db, record.family_id, now)
      throw Errors.unauthorized('Account unavailable')
    }

    const tokens = await withTransaction(this.db, async (trx) => {
      const nextId = uuidv7()
      const pair = await this.issuePair(trx, user, record.family_id, input.ip, input.userAgent, now, nextId)
      await markRefreshTokenReplaced(trx, record.id, nextId, now)
      return pair
    })

    this.userCache.set(user.id, { disabled: false, tokenVersion: user.token_version })
    return { user: toPublicUser(user), tokens }
  }

  async  logout(input: { rawRefreshToken: string | undefined; auth: AuthUser | null }): Promise<void> {
    const now = new Date()
    if (input.auth) {
      this.revokedJti.set(input.auth.jti, input.auth.exp * 1000)
      await revokeRefreshTokenFamily(this.db, input.auth.familyId, now)
      return
    }

    if (input.rawRefreshToken) {
      const record = await findRefreshTokenByHash(this.db, sha256(input.rawRefreshToken))
      if (record) {
        await revokeRefreshTokenFamily(this.db, record.family_id, now)
      }
    }
  }

  async getMe(userId: string): Promise<PublicUser> {
    const user = await findUserById(this.db, userId)
    if (!user || user.disabled === 1) {
      throw Errors.unauthorized("Account unavailable")
    }

    return toPublicUser(user)
  }

  async changePassword(input: {
    userId: string,
    currentPassword: string,
    newPassword: string,
    ip: string,
    userAgent: string | null
  }): Promise<{ user: PublicUser; tokens: TokenPair }> {
    validatePasswordPolicy(input.newPassword)
    const user = await findUserById(this.db, input.userId)

    if (!user || user.disabled === 1) {
      throw Errors.unauthorized("Account unavailable")
    }

    if (!await verifyPassword(input.currentPassword, user.password_hash)) {
      throw Errors.unauthorized('Current password is incorrect')
    }

    const newHash = await hashPassword(input.newPassword)
    const now = new Date()
    const familyId = uuidv7()

    const { nextVersion, tokens } = await withTransaction(this.db, async (trx) => {
      const version = await updatePasswordAndBumpVersion(trx, user.id, newHash)
      await revokeAllUserRefreshTokens(trx, user.id, now)
      const updateUser: UserRow  = { ...user, token_version: version, must_change_password: 0 }

      const pair = await this.issuePair(trx, updateUser,familyId, input.ip, input.userAgent, now)
      return { nextVersion: version, tokens: pair }
    })


    this.userCache.set(user.id, { disabled: false, tokenVersion: nextVersion })
    return {
      user: toPublicUser({ ...user, token_version: nextVersion, must_change_password: 0 }),
      tokens
    }
  }

  async authenticateAccessToken(rawToken: string): Promise<AuthUser | null> {
    const claims = await verifyAccessToken(rawToken, this.config.jwtSecret)
    if (!claims) {
      return null
    }

    this.pruneRevokedJti()
    if (this.revokedJti.has(claims.jti)) {
      return null
    }

    let state = this.userCache.get(claims.sub)

    if (!state) {
      const row = await findUserById(this.db, claims.sub)
      if (!row) {
        return null
      }

      state = { disabled: row.disabled === 1, tokenVersion: row.token_version }
      this.userCache.set(claims.sub, state)
    }

    if (state.disabled || state.tokenVersion !== claims.ver) {
      return null
    }

    return {
      userId: claims.sub,
      role: claims.role,
      familyId: claims.sid,
      jti: claims.jti,
      exp: claims.exp
    }
  }



  private async issuePair(
    db: DbExecutor,
    user: UserRow,
    familyId: string,
    ip: string,
    userAgent: string | null,
    now: Date,
    refreshId = uuidv7()
  ): Promise<TokenPair> {
    const refreshToken = randomToken(32)
    const expireAt = new Date(now.getTime() + this.config.refreshTtlSec * 1000)

    await insertRefreshToken(
      db,
      {
        id: refreshId,
        user_id: user.id,
        family_id: familyId,
        token_hash: sha256(refreshToken),
        replaced_by_id: null,
        expires_at: expireAt,
        revoked_at: null,
        ip,
        user_agent: userAgent ? userAgent.slice(0, 512) : null,
        created_at: now
      }
    )

    const accessToken = await signAccessToken(
      {
        userId: user.id,
        role: user.role,
        tokenVersion: user.token_version,
        familyId,
        jti: uuidv7(),
        ttlSec: this.config.accessTtlSec
      },
      this.config.jwtSecret
    )

    return { accessToken, refreshToken }
  }

  private pruneRevokedJti(): void {
    const now = Date.now()
    for (const [jti, expMs] of this.revokedJti) {
      if (expMs <= now) {
        this.revokedJti.delete(jti)
      }
    }
  }

}


