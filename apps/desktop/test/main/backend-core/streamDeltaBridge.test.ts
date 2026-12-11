import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { StreamDeltaReassembler } from "@argos/client-sdk/streamDeltaReassembler";
import type { StreamDelta, StreamSnapshot } from "@argos/client-sdk/streamDeltaReassembler";
import { WebSocketBridge } from "@argos/client-sdk/websocket-bridge";

/** Stream deltas on the client (docs/issues/stream-deltas). */

const block = (content: string) => ({ type: "content", content, status: "loading", timestamp: 1 });
const delta = (seq: number, ops: StreamDelta["ops"], messageId = "m1"): StreamDelta => ({
  requestId: "r1",
  sessionId: "s1",
  messageId,
  updatedAt: seq,
  seq,
  ops,
});
const reset = (seq: number, content: string) => delta(seq, [{ op: "reset", blocks: [unsafeCoerce(block(content))] }]);
const append = (seq: number, text: string) => delta(seq, [{ op: "append", index: 0, path: ["content"], text }]);
const contents = (snapshots: Array<StreamSnapshot>) =>
  snapshots.map((snapshot) => (snapshot.blocks[0] as { content: string }).content);

describe("StreamDeltaReassembler", () => {
  it("rebuilds snapshots from in-order deltas and ignores duplicates", () => {
    const emitted: Array<StreamSnapshot> = [];
    const reassembler = new StreamDeltaReassembler(
      async () => [],
      (snapshot) => emitted.push(snapshot),
    );
    reassembler.handle(reset(1, "He"));
    reassembler.handle(append(2, "llo"));
    reassembler.handle(append(2, "llo"));
    expect(contents(emitted)).toEqual(["He", "Hello"]);
    expect(emitted[1]).toEqual(expect.objectContaining({ kind: "snapshot", messageId: "m1", sessionId: "s1" }));
  });

  it("resumes on a gap, holding live deltas until the resume answers", async () => {
    const emitted: Array<StreamSnapshot> = [];
    let answer!: (deltas: Array<StreamDelta>) => void;
    const resume = vi.fn(
      (_messageId: string, _afterSeq: number) =>
        new Promise<Array<StreamDelta>>((resolve) => {
          answer = resolve;
        }),
    );
    const reassembler = new StreamDeltaReassembler(resume, (snapshot) => emitted.push(snapshot));
    reassembler.handle(reset(1, "a"));
    reassembler.handle(append(3, "c")); // seq 2 was missed
    reassembler.handle(append(4, "d")); // arrives while resuming
    expect(resume).toHaveBeenCalledWith("m1", 1);
    expect(resume).toHaveBeenCalledTimes(1);

    answer([append(2, "b"), append(3, "c")]);
    await vi.waitFor(() => expect(contents(emitted).at(-1)).toBe("abcd"));
    expect(contents(emitted)).toEqual(["a", "ab", "abc", "abcd"]);
  });

  it("joins a stream midway through a reset from resume", async () => {
    const emitted: Array<StreamSnapshot> = [];
    const reassembler = new StreamDeltaReassembler(
      async () => [reset(7, "joined late")],
      (snapshot) => emitted.push(snapshot),
    );
    reassembler.handle(append(6, "x"));
    await vi.waitFor(() => expect(contents(emitted)).toEqual(["joined late"]));
  });
});

class MockWebSocket {
  static OPEN = 1;
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  sent: Array<Record<string, unknown>> = [];

  constructor() {
    setTimeout(() => {
      this.readyState = MockWebSocket.OPEN;
      this.onopen?.(new Event("open"));
    }, 0);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    this.readyState = 3;
  }

  receive(message: unknown): void {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
  }
}

describe("WebSocketBridge with stream deltas", () => {
  let originalWebSocket: typeof WebSocket;
  beforeEach(() => {
    originalWebSocket = globalThis.WebSocket;
    globalThis.WebSocket = unsafeCoerce<typeof WebSocket>(MockWebSocket);
  });
  afterEach(() => {
    globalThis.WebSocket = originalWebSocket;
  });

  it("opts into deltas and hands listeners full snapshots, resuming over the route on a gap", async () => {
    const bridge = new WebSocketBridge("ws://localhost:9527/api/v1/events");
    await bridge.connect();
    const ws = unsafeCoerce<{ ws: MockWebSocket }>(bridge).ws;
    const snapshots: Array<StreamSnapshot> = [];
    bridge.on("chat.stream.updated", (payload) => snapshots.push(unsafeCoerce<StreamSnapshot>(payload)));

    const subscribed = ws.sent.filter((message) => message.type === "subscribe").map((message) => message.events);
    expect(subscribed).toEqual([["chat.stream.delta"], ["chat.stream.updated"]]);

    ws.receive({ type: "event", name: "chat.stream.delta", payload: reset(1, "Hel") });
    ws.receive({ type: "event", name: "chat.stream.delta", payload: append(2, "lo") });
    expect(contents(snapshots)).toEqual(["Hel", "Hello"]);

    ws.receive({ type: "event", name: "chat.stream.delta", payload: append(4, "!") });
    const request = ws.sent.findLast((message) => message.type === "route");
    expect(request).toEqual(
      expect.objectContaining({ route: "chat.stream.resume", input: { messageId: "m1", afterSeq: 2 } }),
    );
    ws.receive({
      type: "route:response",
      requestId: request?.requestId,
      ok: true,
      output: { events: [append(3, " world"), append(4, "!")] },
    });
    await vi.waitFor(() => expect(contents(snapshots).at(-1)).toBe("Hello world!"));
    bridge.close();
  });
});
