// 控制面入口占位：真正实现见 docs/design.md §18
import {loadConfig} from "./config.ts";
import {createServer} from "./http/server.ts";


const config = loadConfig()
const service = await createServer(config)

await service.app.listen({host: config.host, port: config.port})

async function shutdown(signal: string): Promise<void> {
  service.app.log.info({signal}, 'shutting down control plane')
  await service.close()
  process.exit(0)
}

process.on("SIGTERM", () => shutdown('SIGTERM'))
process.on("SIGINT", () => shutdown('SIGINT'))
