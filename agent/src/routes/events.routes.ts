// 事件流类路由：控制面订阅 WS，接收 snapshot / 会话事件 / 心跳 / worker_exited
// 对应 docs/design.md §8.3.3（失联判定）与 §8.3.4（事件归一化）
import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import type { Upstream } from "../protocol/protocol.ts";
import type { RouteContext } from "./types.ts";

/** 订阅事件的 WS 客户端集合，按连接隔离，断开时移除 */
type Subscriber = { socket: WebSocket; sessions: Set<string> | null };

/** 控制面推上来的订阅帧 */
type SubscribeMessage = { type: string; session_id?: string; from_seq?: number };

export type EventHub = {
  /** 向所有订阅连接广播一帧；已关闭的连接顺手移除 */
  broadcast: (frame: Upstream) => void;
  /** 关闭全部订阅连接，服务退出时调用 */
  close: () => void;
};

export async function registerEventRoutes(app: FastifyInstance, { manager }: RouteContext): Promise<EventHub> {
  const subscribers = new Set<Subscriber>();

  /** 当前所有会话的摘要，snapshot 帧用它对齐控制面状态 */
  const snapshot = (): Upstream => ({
    type: "snapshot",
    at: new Date().toISOString(),
    sessions: manager.summaries(),
  });

  function broadcast(frame: Upstream): void {
    const payload = JSON.stringify(frame);
    for (const subscriber of subscribers) {
      if (subscriber.socket.readyState === subscriber.socket.OPEN) {
        subscriber.socket.send(payload);
      } else {
        subscribers.delete(subscriber);
      }
    }
  }

  app.get("/agent/events", {websocket: true}, (socket: WebSocket) => {
    const subscriber: Subscriber = {socket, sessions: null};
    subscribers.add(subscriber);

    socket.on("message", (raw: Buffer) => {
      try {
        const message = JSON.parse(raw.toString("utf8")) as SubscribeMessage;
        if (message.type === "subscribe" && message.session_id) {
          const session = manager.get(message.session_id);
          if (!session) {
            socket.send(JSON.stringify({type: "error", error: "session not running"}));
            return;
          }
          const from = message.from_seq ?? session.ring.next;
          if (session.ring.has(from)) {
            for (const frame of session.replay(from)) {
              socket.send(JSON.stringify(frame));
            }
          } else {
            socket.send(JSON.stringify(snapshot()));
          }
        }
      } catch (error) {
        socket.send(JSON.stringify({type: "error", error: (error as Error).message}));
      }
    });

    const dispose = () => subscribers.delete(subscriber);
    socket.on("close", dispose);
    socket.on("error", dispose);

    // 新连接立即推一份 snapshot，控制面据此对齐状态
    void broadcast(snapshot());
  });

  return {
    broadcast,
    close: () => {
      for (const subscriber of subscribers) {
        subscriber.socket.close();
      }
    },
  };
}
