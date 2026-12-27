// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingSessionInputRecord } from "@argos/shared/types/agent-interface";

type PendingChanged = (payload: {
  sessionId: string;
  items?: Array<PendingSessionInputRecord>;
  version: number;
}) => void;

const harness = vi.hoisted(() => ({
  listPendingInputs: vi.fn<(sessionId: string) => Promise<Array<PendingSessionInputRecord>>>(),
  pendingChanged: null as PendingChanged | null,
  streamCompleted: null as ((payload: { sessionId: string }) => void) | null,
  streamFailed: null as ((payload: { sessionId: string }) => void) | null,
  connectionChanged: null as ((state: { connected: boolean }) => void) | null,
}));

vi.mock("#api/SessionClient", () => ({
  createSessionClient: () => ({
    listPendingInputs: harness.listPendingInputs,
    onPendingInputsChanged: (listener: PendingChanged) => {
      harness.pendingChanged = listener;
      return () => {};
    },
  }),
}));

vi.mock("#api/ChatClient", () => ({
  createChatClient: () => ({
    onStreamCompleted: (listener: (payload: { sessionId: string }) => void) => {
      harness.streamCompleted = listener;
      return () => {};
    },
    onStreamFailed: (listener: (payload: { sessionId: string }) => void) => {
      harness.streamFailed = listener;
      return () => {};
    },
  }),
}));

vi.mock("#api/runtime", () => ({
  subscribeRuntimeConnectionState: (listener: (state: { connected: boolean }) => void) => {
    harness.connectionChanged = listener;
    return () => {};
  },
}));

const item = (id: string, queueOrder = 0): PendingSessionInputRecord => ({
  id,
  sessionId: "s1",
  mode: "queue",
  state: "pending",
  payload: { text: id },
  queueOrder,
  claimedAt: null,
  consumedAt: null,
  createdAt: 1,
  updatedAt: 1,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function importStore() {
  // oxlint-disable-next-line landmines/no-cold-import-in-test -- fresh store module state per test
  return await import("./pendingInput");
}

describe("pending input store sync", () => {
  beforeEach(() => {
    vi.resetModules();
    harness.listPendingInputs.mockReset();
    harness.pendingChanged = null;
    harness.streamCompleted = null;
    harness.streamFailed = null;
    harness.connectionChanged = null;
  });

  it("keeps the newest load and ignores an older response that resolves later", async () => {
    const first = deferred<Array<PendingSessionInputRecord>>();
    const second = deferred<Array<PendingSessionInputRecord>>();
    harness.listPendingInputs.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const store = await importStore();

    const older = store.loadPendingInputs("s1");
    const newer = store.loadPendingInputs("s1");
    second.resolve([item("new")]);
    await newer;
    first.resolve([item("stale")]);
    await older;

    expect(store.queueItems().map((entry) => entry.id)).toEqual(["new"]);
  });

  it("does not let a pre-clear load overwrite a newer session load", async () => {
    const older = deferred<Array<PendingSessionInputRecord>>();
    const fresh = deferred<Array<PendingSessionInputRecord>>();
    harness.listPendingInputs.mockReturnValueOnce(older.promise).mockReturnValueOnce(fresh.promise);
    const store = await importStore();

    const stale = store.loadPendingInputs("s1");
    store.clear();
    const current = store.loadPendingInputs("s1");
    fresh.resolve([item("fresh")]);
    await current;
    older.resolve([item("zombie")]);
    await stale;

    expect(store.queueItems().map((entry) => entry.id)).toEqual(["fresh"]);
  });

  it("reconciles on turn completion, turn failure, reconnect, and pending-input changes", async () => {
    harness.listPendingInputs.mockResolvedValue([]);
    const store = await importStore();
    await store.loadPendingInputs("s1");
    expect(harness.listPendingInputs).toHaveBeenCalledTimes(1);

    harness.listPendingInputs.mockResolvedValue([item("completed")]);
    harness.streamCompleted?.({ sessionId: "s1" });
    await vi.waitFor(() => expect(store.queueItems().map((entry) => entry.id)).toEqual(["completed"]));

    harness.listPendingInputs.mockResolvedValue([item("failed")]);
    harness.streamFailed?.({ sessionId: "s1" });
    await vi.waitFor(() => expect(store.queueItems().map((entry) => entry.id)).toEqual(["failed"]));

    harness.listPendingInputs.mockResolvedValue([]);
    harness.pendingChanged?.({ sessionId: "s1", version: 2 });
    await vi.waitFor(() => expect(store.queueItems()).toEqual([]));

    harness.listPendingInputs.mockResolvedValue([item("reconnected")]);
    harness.connectionChanged?.({ connected: true });
    await vi.waitFor(() => expect(store.queueItems().map((entry) => entry.id)).toEqual(["reconnected"]));
  });
});
