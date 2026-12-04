// 会话进程帧编解码
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import { encodeFrame, MAX_FRAME_BYTES, readFrames } from "../src/protocol/frames.ts";

describe("encodeFrame", () => {
  it("输出单行 JSON 并以换行结尾", () => {
    const line = encodeFrame({ type: "abort", req_id: "r1" });
    assert.equal(line.endsWith("\n"), true);
    assert.deepEqual(JSON.parse(line), { type: "abort", req_id: "r1" });
  });

  it("超过 1 MiB 直接拒绝", () => {
    const huge = "x".repeat(MAX_FRAME_BYTES + 1);
    assert.throws(() => encodeFrame({ type: "prompt", req_id: "r1", text: huge }));
  });
});

describe("readFrames", () => {
  it("逐行解析并跳过空行", async () => {
    const input = Readable.from(['{"type":"ready","pid":1,"pi_version":"1","session_file":"f"}\n', "\n", '{"type":"log","level":"info","message":"hi"}\n']);
    const frames = [];
    for await (const frame of readFrames(input)) {
      frames.push(frame);
    }
    assert.equal(frames.length, 2);
    assert.equal(frames[0]?.type, "ready");
  });

  it("缺 type 的帧报协议错误", async () => {
    const input = Readable.from(["{\"kind\":\"x\"}\n"]);
    await assert.rejects(async () => {
      for await (const _ of readFrames(input)) {
        // 不应产出任何帧
      }
    }, /missing a type/);
  });
});
