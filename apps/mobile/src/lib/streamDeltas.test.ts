import { describe, expect, test } from "bun:test";
import { applyStreamDelta, StreamDeltaReassembler, withDeltaOptIn } from "./streamDeltas";
import type { StreamDelta, StreamSnapshot } from "./streamDeltas";

const delta = (seq: number, ops: StreamDelta["ops"]): StreamDelta => ({
  requestId: "r1",
  sessionId: "s1",
  messageId: "m1",
  updatedAt: seq,
  seq,
  ops,
});
const block = (content: string) => ({ type: "content", content, status: "loading", timestamp: 1 });
/** The reassembler's resume handling is promise-only; this drains it without timers. */
const drainMicrotasks = async () => {
  for (let index = 0; index < 20; index += 1) {
    await Promise.resolve();
  }
};
const contents = (snapshots: Array<StreamSnapshot>) => snapshots.map((snapshot) => snapshot.blocks[0]?.content);

describe("stream deltas (mobile copy)", () => {
  test("applies every op kind without mutating its input", () => {
    const start = [block("a"), { type: "tool_call", status: "loading", timestamp: 2, tool_call: { response: "x" } }];
    const next = applyStreamDelta(start, [
      { op: "append", index: 0, path: ["content"], text: "b" },
      { op: "append", index: 1, path: ["tool_call", "response"], text: "y" },
      { op: "set", index: 2, block: block("new") },
    ]);
    expect(next.map((item) => item.content ?? (item.tool_call as { response: string }).response)).toEqual([
      "ab",
      "xy",
      "new",
    ]);
    expect(start[0]?.content).toBe("a");
    expect(applyStreamDelta(next, [{ op: "truncate", length: 1 }])).toHaveLength(1);
    expect(() => applyStreamDelta([], [{ op: "append", index: 0, path: ["content"], text: "x" }])).toThrow(/gap/);
  });

  test("resumes over a gap and replays deltas held meanwhile", async () => {
    const emitted: Array<StreamSnapshot> = [];
    const reassembler = new StreamDeltaReassembler(
      async () => [delta(2, [{ op: "append", index: 0, path: ["content"], text: "b" }])],
      (snapshot) => emitted.push(snapshot),
    );
    reassembler.handle(delta(1, [{ op: "reset", blocks: [block("a")] }]));
    reassembler.handle(delta(3, [{ op: "append", index: 0, path: ["content"], text: "c" }]));
    reassembler.handle(delta(4, [{ op: "append", index: 0, path: ["content"], text: "d" }]));
    await drainMicrotasks();
    // The resume returned only seq 2; seq 3 (the delta that showed the gap) and
    // seq 4 (arrived meanwhile) were held and apply after it.
    expect(contents(emitted)).toEqual(["a", "ab", "abc", "abcd"]);
  });

  test("does not retry in a loop when a resume fails", async () => {
    let calls = 0;
    const reassembler = new StreamDeltaReassembler(
      async () => {
        calls += 1;
        throw new Error("offline");
      },
      () => undefined,
    );
    reassembler.handle(delta(1, [{ op: "reset", blocks: [block("a")] }]));
    reassembler.handle(delta(3, [{ op: "append", index: 0, path: ["content"], text: "c" }]));
    await drainMicrotasks();
    expect(calls).toBe(1);
  });

  test("a resume that answers after the stream ended emits nothing", async () => {
    const emitted: Array<unknown> = [];
    let answer: (deltas: Array<StreamDelta>) => void = () => undefined;
    const reassembler = new StreamDeltaReassembler(
      () => new Promise((resolve) => (answer = resolve)),
      (snapshot) => emitted.push(snapshot),
    );
    // Joined mid-stream: the first delta seen is a gap.
    reassembler.handle(delta(5, [{ op: "append", index: 0, path: ["content"], text: "e" }]));
    reassembler.end("m1");
    answer([delta(6, [{ op: "reset", blocks: [block("final")] }])]);
    await drainMicrotasks();
    reassembler.handle(delta(7, [{ op: "reset", blocks: [block("late")] }]));
    expect(emitted).toEqual([]);
  });

  test("opts into deltas only when stream snapshots are wanted", () => {
    expect(withDeltaOptIn(["chat.stream.updated"])).toEqual(["chat.stream.updated", "chat.stream.delta"]);
    expect(withDeltaOptIn(["sessions.updated"])).toEqual(["sessions.updated"]);
  });
});
