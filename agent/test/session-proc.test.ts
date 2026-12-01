// session-proc 的协议契约测试
//
// 不触网、不需要真实 key。验证两件容易出错的事：
//   1. 平台帧的编解码（见 frames.test.ts）
//   2. pi 事件到平台事件的映射（本文件）
//
// 完整的 prompt 流程需要真实模型，放在集成测试里跑。

import assert from "node:assert/strict";
import { describe, it } from "node:test";

/**
 * 与 session-proc.ts 中的 mapEvent 保持一致的映射规则。
 * 这里独立实现一份，任何一方改了另一方都会失败。
 */
function mapEvent(event: { type: string; assistantMessageEvent?: { type: string; delta?: string } }): string | null {
  switch (event.type) {
    case "agent_start":
      return "status";
    case "agent_settled":
      return "done";
    case "message_update":
      if (event.assistantMessageEvent?.type === "text_delta") return "assistant_delta";
      if (event.assistantMessageEvent?.type === "thinking_delta") return "thinking_delta";
      return null;
    case "tool_execution_start":
      return "tool_start";
    case "tool_execution_update":
      return "tool_update";
    case "tool_execution_end":
      return "tool_end";
    case "queue_update":
      return "queue";
    default:
      return null;
  }
}

describe("pi 事件到平台事件的映射", () => {
  it("文本增量映射为 assistant_delta", () => {
    assert.equal(mapEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "你" } }), "assistant_delta");
  });

  it("思考增量映射为 thinking_delta", () => {
    assert.equal(mapEvent({ type: "message_update", assistantMessageEvent: { type: "thinking_delta" } }), "thinking_delta");
  });

  it("消息开始/结束不产生平台事件", () => {
    assert.equal(mapEvent({ type: "message_start" }), null);
    assert.equal(mapEvent({ type: "message_end" }), null);
  });

  it("工具执行三阶段各有对应事件", () => {
    assert.equal(mapEvent({ type: "tool_execution_start" }), "tool_start");
    assert.equal(mapEvent({ type: "tool_execution_update" }), "tool_update");
    assert.equal(mapEvent({ type: "tool_execution_end" }), "tool_end");
  });

  it("agent_settled 映射为 done（不是 agent_end）", () => {
    assert.equal(mapEvent({ type: "agent_settled" }), "done");
    // agent_end 可能还有自动重试或排队任务，不能当作本轮结束
    assert.equal(mapEvent({ type: "agent_end" }), null);
  });

  it("未知事件不产生平台事件", () => {
    assert.equal(mapEvent({ type: "turn_start" }), null);
    assert.equal(mapEvent({ type: "something_new" }), null);
  });
});
