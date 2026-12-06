import type {LoginGuard} from './LoginGuard.ts'
import {Errors} from '../../lib/errors.ts'

type Bucket = {
  attempts: number[],
  lockedUntil: number
}

const WINDOW_MS = 60_000
const MAX_PER_MIN = 5
const LOCK_MS = 15 * 60_000

export class MemoryLoginGuard implements LoginGuard {

  private readonly buckets = new Map<string, Bucket>()

  private checkKey(key: string, now: number) {
    const bucket = this.buckets.get(key)

    if (!bucket) {
      return
    }

    if (bucket.lockedUntil > now) {
      throw Errors.tooManyRequests('Too many failed login attempts, please try again later.')
    }

    bucket.attempts = bucket.attempts.filter(ts => now - ts < WINDOW_MS)

    if (bucket.attempts.length >= MAX_PER_MIN) {
      bucket.lockedUntil = now + LOCK_MS
      throw Errors.tooManyRequests('Too many failed login attempts, please try again later.')
    }
  }

  private recordKey(key: string, now: number): void {
    const bucket = this.buckets.get(key) ?? { attempts: [], lockedUntil: 0 }
    bucket.attempts = bucket.attempts.filter(ts => now - ts < WINDOW_MS)
    bucket.attempts.push(now)
    if (bucket.attempts.length >= MAX_PER_MIN) {
      bucket.lockedUntil = now + LOCK_MS
    }
    this.buckets.set(key, bucket)
  }

  async assertAllowed(ip: string, username: string) {
    const now = Date.now()
    this.checkKey(`ip:${ip}`, now)
    this.checkKey(`user:${username}`, now)
  }

 async recordFailure(ip: string, username: string) {
    const now = Date.now()
    this.recordKey(`ip:${ip}`, now)
    this.recordKey(`user:${username}`, now)
  }

  async reset(ip: string, username: string) {
    this.buckets.delete(`ip:${ip}`)
    this.buckets.delete(`user:${username}`)
  }


}
