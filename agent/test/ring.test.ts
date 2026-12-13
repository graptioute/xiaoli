// EventRing 的容量、补发与淘汰行为
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EventRing } from "../src/protocol/ring.ts";
import type { SessionEventFrame } from "../src/protocol/protocol.ts";

function frame(seq: number): SessionEventFrame {
  return { type: "event", session_id: "s-1", epoch: "e-1", seq, kind: "assistant_delta", payload: { text: String(seq) } };
}

describe("EventRing", () => {
  it("按序号补发，包含起始序号", () => {
    const ring = new EventRing("s-1", 10);
    for (let seq = 1; seq <= 5; seq++) {
      ring.push(frame(seq));
    }
    assert.deepEqual(ring.since(3).map((f) => f.seq), [3, 4, 5]);
  });

  it("超出容量时淘汰最旧的，并判定无法补发", () => {
    const ring = new EventRing("s-1", 3);
    for (let seq = 1; seq <= 5; seq++) {
      ring.push(frame(seq));
    }
    assert.equal(ring.size, 3);
    assert.equal(ring.has(1), false);
    assert.equal(ring.has(4), true);
  });

  it("序号还没到时视为可以补发（无需 snapshot）", () => {
    const ring = new EventRing("s-1", 3);
    ring.push(frame(1));
    assert.equal(ring.has(2), true);
    assert.equal(ring.next, 2);
  });
});
