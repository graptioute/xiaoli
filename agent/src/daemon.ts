// Worker Agent 入口：启动 Fastify 服务，处理退出信号
// 对应 docs/design.md §8.6
import { loadConfig } from "./config.ts";
import { createAgentService } from "./http/server.ts";

const config = loadConfig();
const service = await createAgentService(config);

const [host, portText] = config.listen.split(":");
await service.app.listen({ host: host ?? "0.0.0.0", port: Number(portText ?? "7000") });
console.log(`[agent] listening on ${config.listen}, advertise ${config.advertise}`);

/** 进程退出前关闭所有会话进程，避免留下孤儿 */
async function shutdown(signal: string): Promise<void> {
  await service.app.log.info({ signal }, "shutting down");
  await service.close();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
