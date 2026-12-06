import type {LoginGuard} from './LoginGuard.ts'
import type {AppRedis} from '../../store/redis.ts'
import {Errors} from '../../lib/errors.ts'

const WINDOW_SEC = 60
const MAX_PER_MIN = 5
const LOCK_SEC = 15 * 60

/**
 * Redis 版：重启不丢失，多实例共享
 */
export class RedisLoginGuard implements LoginGuard {

  private readonly redis: AppRedis

  constructor(redis: AppRedis) {
    this.redis = redis
  }

  private failKey(kind: 'ip' | 'user', val: string): string {
    return `xiaoli:login_fail:${kind}:${val}`
  }

  private lockKey(kind: 'ip' | 'user', val: string) {
    return `xiaoli:login_lock:${kind}:${val}`
  }

  private async bump(kind: 'ip' | 'user', val: string) {
    const key = this.failKey(kind, val)
    const count = await this.redis.incr(key)
    if (count === 1) {
      await this.redis.expire(key, WINDOW_SEC)
    }


    if (count >= MAX_PER_MIN) {
      await this.redis.set(this.lockKey(kind, val), '1', 'EX', LOCK_SEC
      )
    }
  }

  async recordFailure(ip: string, username: string): Promise<void> {
    await Promise.all([this.bump('ip', ip), this.bump('user', username)])
  }


  async assertAllowed(ip: string, username: string): Promise<void> {
    const [ipLocked, userLocked] = await this.redis.mget(
      this.lockKey('ip', ip),
      this.lockKey('user', username),
    )

    if (ipLocked || userLocked) {
      throw Errors.tooManyRequests('Too many failed login attempts, please try again later.')
    }
  }

  async reset(ip: string, username: string): Promise<void> {
    await this.redis.del(
      this.failKey('ip', ip),
      this.failKey('user', username),
      this.lockKey('ip', ip),
      this.lockKey('user', username),
    )
  }

}
