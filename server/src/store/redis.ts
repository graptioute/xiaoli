import { Redis } from 'ioredis'

export type AppRedis = Redis

export function createRedis(redisUrl: string): AppRedis {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    lazyConnect: false
  })
}


export async function pingRedis(redis: AppRedis) {
  const res = await redis.ping()
  if (res !== 'PONG') {
    throw new Error(`Unexpected redis PING response:${res}`)
  }
}
