import {loadConfig} from "./config.ts";
import {createServer} from "./http/server.ts";
import {createDb, pingDb} from "./store/db.ts";

const config = loadConfig()
const db = createDb(config.databaseUrl, config.dbPoolLimit)
await pingDb(db)

const service = await createServer(config, {db})

await service.app.listen({host: config.host, port: config.port})

async function shutdown(signal: string): Promise<void> {
  service.app.log.info({signal}, 'shutting down control plane')
  await service.close()
  await db.destroy()
  process.exit(0)
}

process.on("SIGTERM", () => shutdown('SIGTERM'))
process.on("SIGINT", () => shutdown('SIGINT'))
