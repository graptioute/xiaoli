import type {AppRedis} from '../redis.ts'

const PREFIX = 'xiaoli:'

export type RefreshTokenRecord = {
  id: string,
  userId: string,
  familyId: string,
  tokenVersion: number,
  status: 'active' | 'rotated' | 'revoked',
  ip: string,
  userAgent: string | null,
  createdAt: number
}

export type CachedAuthState = {
  disabled: boolean,
  tokenVersion: number
}

export type RotateResult = 'OK' | 'NOT_FOUND' | 'REVOKED' | 'VERSION_MISMATCH' | 'REUSE_DETECTED'


/**
 * 原子轮换 Refresh Token：
 * KEYS[1] = xiaoli:rt:<oldHash>
 * KEYS[2] = xiaoli:rt:<newHash>
 * KEYS[3] = xiaoli:rt_family_revoked:<familyId>
 * ARGV[1] = newRecordJson
 * ARGV[2] = ttlSec
 * ARGV[3] = expectedTokenVersion
 */
const ROTATE_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return 'NOT_FOUND'
end

if redis.call('EXISTS', KEYS[3]) == 1 then
  return 'REVOKED'
end

local data = cjson.decode(raw)
if tonumber(data.tokenVersion) ~= tonumber(ARGV[3]) then
  return 'VERSION_MISMATCH'
end

local ttl = tonumber(ARGV[2])
if data.status == 'rotated' then
  redis.call('SET', KEYS[3], '1', 'EX', ttl)
  return 'REUSE_DETECTED'
end

if data.status ~= 'active' then
  return 'REVOKED'
end

data.status = 'rotated'
redis.call('SET', KEYS[1], cjson.encode(data), 'KEEPTTL')
redis.call('SET', KEYS[2], ARGV[1], 'EX', ttl)
return 'OK'
`;

const USER_AUTH_TTL_SEC = 3600

export class RedisAuthTokenStore {
  private readonly redis: AppRedis

  constructor(redis: AppRedis) {
    this.redis = redis
  }

  private rtKey(hashHex: string): string {
    return `${PREFIX}rt:${hashHex}`
  }

  private familyRevokeKey(familyId: string) {
    return `${PREFIX}rt_family_revoked:${familyId}`
  }

  private jtiRevokedKey(jti: string): string {
    return `${PREFIX}jwt_revoked:${jti}`
  }

  private userAuthKey(userId: string): string {
    return `${PREFIX}user_auth:${userId}`
  }

  async saveRefreshToken(hashHex: string, record: RefreshTokenRecord, ttlSec: number): Promise<void> {
    await this.redis.set(this.rtKey(hashHex), JSON.stringify(record), 'EX', ttlSec)
  }

  async getRefreshToken(hashHex: string): Promise<RefreshTokenRecord | null> {
    const raw = await this.redis.get(this.rtKey(hashHex))
    if (!raw) {
      return null
    }

    return JSON.parse(raw) as RefreshTokenRecord
  }

  async rotateRefreshToken(params: {
    oldHashHex: string,
    newHashHex: string,
    familyId: string,
    expectedTokenVersion: number,
    newRecord: RefreshTokenRecord,
    ttlSec: number
  }) {
    const result = await this.redis.eval(
      ROTATE_LUA,
      3,
      this.rtKey(params.oldHashHex),
      this.rtKey(params.newHashHex),
      this.familyRevokeKey(params.familyId),
      JSON.stringify(params.newRecord),
      String(params.ttlSec),
      String(params.expectedTokenVersion)
    )

    return String(result) as RotateResult
  }


  async revokeFamily(familyId: string, ttlSec: number): Promise<void> {
    await this.redis.set(this.familyRevokeKey(familyId), "1", "EX", ttlSec)
  }

  async revokeAccessJti(jti: string, expEpochSec: number): Promise<void> {
    const remainSec = expEpochSec - Math.floor(Date.now() / 1000)
    if (remainSec <= 0) {
      return
    }

    await this.redis.set(this.jtiRevokedKey(jti), '1', 'EX', remainSec)
  }

  async isAccessJtiRevoked(jti: string): Promise<boolean> {
    const exits = await this.redis.exists(this.jtiRevokedKey(jti))
    return exits === 1
  }

  async getUserAuthState(userId:string): Promise<CachedAuthState | null> {
    const raw = await this.redis.get(this.userAuthKey(userId))
    if (!raw) {
      return null
    }

    return JSON.parse(raw) as CachedAuthState
  }

  async setUserAuthState(userId: string, state: CachedAuthState): Promise<void> {
    await this.redis.set(this.userAuthKey(userId), JSON.stringify(state), 'EX', USER_AUTH_TTL_SEC)
  }

  async invalidateUserAuthState(userId: string): Promise<void> {
    await this.redis.del(this.userAuthKey(userId))
  }

}
