import { describe, expect, it, vi } from "bun:test";
import { applyStreamDelta, diffStreamBlocks } from "@argos/shared-contracts";
import type { StreamDiffState } from "@argos/shared-contracts";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chatStreamResumeRoute } from "@argos/shared-contracts/routes";
import { createDaemonDispatcher } from "../src/dispatch/daemonDispatcher";
import { BunEventPublisher } from "../src/host/bun-event-publisher";
import { DaemonConfigPresenter } from "../src/host/daemonConfigPresenter";
import { StreamDeltaTracker } from "../src/host/streamDeltaTracker";

/** Sequenced stream deltas (docs/issues/stream-deltas). */

type Block = Record<string, unknown>;
const text = (content: string, status = "loading"): Block => ({ type: "content", content, status, timestamp: 1 });
const tool = (response: string, status = "loading"): Block => ({
  type: "tool_call",
  status,
  timestamp: 2,
  tool_call: { id: "t1", name: "bash", params: "{}", response },
});
const image = (): Block => ({
  type: "image",
  status: "success",
  timestamp: 3,
  image_data: { data: "A".repeat(200_000), mimeType: "image/png" },
});

describe("diffStreamBlocks / applyStreamDelta", () => {
  it("round-trips a realistic stream with small ops", () => {
    const frames: Array<Array<Block>> = [
      [text("He")],
      [text("Hello")],
      [text("Hello"), tool("")],
      [text("Hello"), tool("a.txt\n")],
      [text("Hello"), tool("a.txt\nb.txt", "success")],
      [text("Hello"), tool("a.txt\nb.txt", "success"), image()],
      [text("Hello"), tool("a.txt\nb.txt", "success"), image(), text("Done")],
      [text("Hello", "success"), tool("a.txt\nb.txt", "success"), image(), text("Done!", "success")],
      [text("Hello", "success")],
    ];
    let state: StreamDiffState | null = null;
    let client: Array<Block> = [];
    const opKinds: Array<string> = [];
    let bytesAfterImage = 0;
    frames.forEach((frame, index) => {
      const { ops, state: next } = diffStreamBlocks(state, frame);
      state = next;
      client = applyStreamDelta(client, ops);
      expect(client).toEqual(frame);
      opKinds.push(ops.map((op) => (op.op === "append" ? `append:${op.path.join(".")}` : op.op)).join(","));
      if (index === 6) {
        bytesAfterImage = JSON.stringify(ops).length;
      }
    });
    expect(opKinds).toEqual([
      "reset",
      "append:content",
      "set",
      "append:tool_call.response",
      "set",
      "set",
      "set",
      "set,set",
      "truncate",
    ]);
    // A token after a 200 KB image costs bytes, not the image again.
    expect(bytesAfterImage).toBeLessThan(500);
  });

  it("emits nothing for an unchanged snapshot and rejects ops that do not fit", () => {
    const { state } = diffStreamBlocks(null, [text("a")]);
    expect(diffStreamBlocks(state, [text("a")]).ops).toEqual([]);
    expect(() => applyStreamDelta([], [{ op: "append", index: 0, path: ["content"], text: "x" }])).toThrow(/gap/);
    expect(() => applyStreamDelta([], [{ op: "set", index: 2, block: unsafeCoerce(text("x")) }])).toThrow(/gap/);
  });

  it("does not mutate the blocks it was given", () => {
    const original = [text("a")];
    const next = applyStreamDelta(original, [{ op: "append", index: 0, path: ["content"], text: "b" }]);
    expect(original[0]?.content).toBe("a");
    expect(next[0]?.content).toBe("ab");
  });
});

describe("StreamDeltaTracker", () => {
  const snapshot = (blocks: Array<Block>, messageId = "m1") => ({
    requestId: "r1",
    sessionId: "s1",
    messageId,
    updatedAt: 1,
    blocks,
  });

  it("numbers deltas per message and skips unchanged snapshots", () => {
    const tracker = new StreamDeltaTracker();
    expect(tracker.update(snapshot([text("a")]), true)?.seq).toBe(1);
    expect(tracker.update(snapshot([text("a")]), true)).toBeNull();
    expect(tracker.update(snapshot([text("ab")]), true)?.seq).toBe(2);
    expect(tracker.update(snapshot([text("x")], "m2"), true)?.seq).toBe(1);
  });

  it("sends a reset after snapshots published with no delta client", () => {
    const tracker = new StreamDeltaTracker();
    tracker.update(snapshot([text("a")]), true);
    tracker.update(snapshot([text("ab")]), false);
    const next = tracker.update(snapshot([text("abc")]), true);
    expect(next?.ops[0]?.op).toBe("reset");
    expect(next?.seq).toBe(2);
  });

  it("resumes from the kept deltas, else with a reset of the latest snapshot", () => {
    const tracker = new StreamDeltaTracker();
    let content = "";
    for (let index = 0; index < 200; index += 1) {
      content += "x";
      tracker.update(snapshot([text(content)]), true);
    }
    const recent = tracker.resume("m1", 190);
    expect(recent.map((delta) => delta.seq)).toEqual([191, 192, 193, 194, 195, 196, 197, 198, 199, 200]);

    const reset = tracker.resume("m1", 10);
    expect(reset).toHaveLength(1);
    expect(reset[0]?.seq).toBe(201);
    expect(applyStreamDelta([], reset[0]!.ops)).toEqual([text(content)]);
    expect(tracker.resume("m1", 201)).toEqual([]);
    expect(tracker.resume("unknown", 0)).toEqual([]);
  });

  it("drops streams that never end: idle ones, and the oldest past the cap", () => {
    let now = 0;
    const tracker = new StreamDeltaTracker(() => now);
    tracker.update(snapshot([text("a")], "orphan"), true);
    now = 11 * 60 * 1000;
    tracker.update(snapshot([text("a")], "fresh-0"), true);
    expect(tracker.resume("orphan", 0)).toEqual([]);

    for (let index = 1; index < 100; index += 1) {
      now += 1;
      tracker.update(snapshot([text("a")], `fresh-${index}`), true);
    }
    expect(tracker.size).toBe(64);
    expect(tracker.resume("fresh-0", 0)).toEqual([]);
    expect(tracker.resume("fresh-99", 0)).toHaveLength(1);
  });

  it("continues the seq of a dropped stream that publishes again", () => {
    let now = 0;
    const tracker = new StreamDeltaTracker(() => now);
    tracker.update(snapshot([text("a")], "slow"), true);
    tracker.update(snapshot([text("ab")], "slow"), true);
    now = 11 * 60 * 1000;
    tracker.update(snapshot([text("x")], "other"), true); // sweeps "slow"
    const resumed = tracker.update(snapshot([text("abc")], "slow"), true);
    // Clients hold seq 2; restarting at 1 would be ignored as old.
    expect(resumed?.seq).toBe(3);
    expect(resumed?.ops[0]?.op).toBe("reset");
  });

  it("forgets a finished stream after a grace period", () => {
    vi.useFakeTimers();
    try {
      const tracker = new StreamDeltaTracker();
      tracker.update(snapshot([text("a")]), true);
      tracker.end("m1");
      expect(tracker.resume("m1", 0)).toHaveLength(1);
      vi.advanceTimersByTime(31_000);
      expect(tracker.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("BunEventPublisher stream fan-out", () => {
  const socket = (subscriptions: Array<string>) => {
    const sent: Array<{ name: string; payload: Record<string, unknown> }> = [];
    return {
      sent,
      ws: unsafeCoerce<Parameters<BunEventPublisher["addClient"]>[0]>({
        data: { subscriptions: new Set(subscriptions) },
        send: (data: string) => {
          const parsed = JSON.parse(data) as { name: string; payload: Record<string, unknown> };
          sent.push(parsed);
        },
      }),
    };
  };
  const update = (content: string) => ({
    kind: "snapshot",
    requestId: "r1",
    sessionId: "s1",
    messageId: "m1",
    updatedAt: 1,
    blocks: [text(content)],
  });

  it("sends deltas to opted-in sockets and snapshots to the rest; handlers still get snapshots", () => {
    const publisher = new BunEventPublisher();
    const delta = socket(["chat.stream.updated", "chat.stream.delta"]);
    const legacy = socket(["chat.stream.updated"]);
    const wildcard = socket(["*"]);
    const unrelated = socket(["sessions.status.changed"]);
    for (const client of [delta, legacy, wildcard, unrelated]) {
      publisher.addClient(client.ws);
    }
    const handled: Array<unknown> = [];
    publisher.subscribe("chat.stream.updated", (payload) => handled.push(payload));

    publisher.publish("chat.stream.updated", update("He"));
    publisher.publish("chat.stream.updated", update("Hello"));

    expect(delta.sent.map((item) => [item.name, item.payload.seq])).toEqual([
      ["chat.stream.delta", 1],
      ["chat.stream.delta", 2],
    ]);
    expect(delta.sent[1]?.payload.ops).toEqual([{ op: "append", index: 0, path: ["content"], text: "llo" }]);
    expect(legacy.sent.map((item) => item.name)).toEqual(["chat.stream.updated", "chat.stream.updated"]);
    expect(wildcard.sent.map((item) => item.name)).toEqual(["chat.stream.updated", "chat.stream.updated"]);
    expect(unrelated.sent).toEqual([]);
    expect(handled).toHaveLength(2);

    expect(publisher.resumeStream("m1", 1).map((item) => item.seq)).toEqual([2]);
  });
});

describe("chat.stream.resume route", () => {
  it("answers from the real publisher through the dispatcher", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "argos-stream-resume-"));
    try {
      const publisher = new BunEventPublisher();
      const args: Array<unknown> = new Array(24).fill(undefined);
      args[0] = new DaemonConfigPresenter(path.join(root, "config"), path.join(root, "data"));
      args[1] = publisher;
      args[2] = {};
      args[3] = {};
      // The dispatcher takes ~24 wide collaborators; this route only touches the publisher.
      const dispatcher = createDaemonDispatcher(...unsafeCoerce<Parameters<typeof createDaemonDispatcher>>(args));
      publisher.addClient(
        unsafeCoerce({ data: { subscriptions: new Set(["chat.stream.delta"]) }, send: () => undefined }),
      );
      for (const content of ["a", "ab", "abc"]) {
        publisher.publish("chat.stream.updated", {
          kind: "snapshot",
          requestId: "r1",
          sessionId: "s1",
          messageId: "m1",
          updatedAt: 1,
          blocks: [text(content)],
        });
      }

      const output = unsafeCoerce<{ events: Array<{ seq: number }> }>(
        await dispatcher(chatStreamResumeRoute.name, { messageId: "m1", afterSeq: 1 }),
      );
      expect(output.events.map((event) => event.seq)).toEqual([2, 3]);
      expect(
        unsafeCoerce<{ events: Array<unknown> }>(
          await dispatcher(chatStreamResumeRoute.name, { messageId: "unknown", afterSeq: 0 }),
        ).events,
      ).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
