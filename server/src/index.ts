import { loadConfig } from './config.ts'
import { createServer } from './http/server.ts'
import { initIdGenerator } from './lib/id.ts'
import { createDb, pingDb } from './store/db.ts'
import { createRedis, pingRedis } from './store/redis.ts'

const config = loadConfig()

initIdGenerator(config.nodeId)

const db = createDb(config.databaseUrl, config.dbPoolLimit)
const redis = createRedis(config.redisUrl)

await Promise.all([pingDb(db), pingRedis(redis)])

const service = await createServer(config, { db, redis })

await service.app.listen({ host: config.host, port: config.port })

async function shutdown(signal: string): Promise<void> {
	service.app.log.info({ signal }, 'shutting down control plane')
	await service.close()
	await redis.quit()
	await db.destroy()
	process.exit(0)
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
