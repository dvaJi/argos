import { Database } from "bun:sqlite";
import { describe, expect, it, vi } from "bun:test";
import { COMMAND_RECEIPTS_DDL, CommandIdConflictError, CommandReceiptStore } from "../src/host/commandReceipts";

const newStore = (now = () => 1_000) => {
  const db = new Database(":memory:");
  db.exec(COMMAND_RECEIPTS_DDL);
  return { db, store: new CommandReceiptStore(db, now) };
};

const key = { commandId: "cmd-1", sessionId: "s1", route: "chat.sendMessage" };

describe("CommandReceiptStore", () => {
  it("runs a command once and replays its result for a repeat", async () => {
    const { store } = newStore();
    const execute = vi.fn(async () => ({ accepted: true, messageId: "m1" }));

    const first = await store.run(key, execute);
    const second = await store.run(key, execute);

    expect(first).toEqual({ accepted: true, messageId: "m1" });
    expect(second).toEqual(first);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("shares one execution between concurrent duplicates", async () => {
    const { store } = newStore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const execute = vi.fn(async () => {
      await gate;
      return { queued: true };
    });

    const a = store.run(key, execute);
    const b = store.run(key, execute);
    release();

    expect(await Promise.all([a, b])).toEqual([{ queued: true }, { queued: true }]);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("stores nothing for a failed command, so its retry runs fresh", async () => {
    const { store } = newStore();
    await expect(
      store.run(key, async () => {
        throw new Error("agent not found");
      }),
    ).rejects.toThrow("agent not found");

    const retry = vi.fn(async () => ({ accepted: true }));
    await expect(store.run(key, retry)).resolves.toEqual({ accepted: true });
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("rejects a command id reused for another session or route", async () => {
    const { store } = newStore();
    await store.run(key, async () => ({ ok: true }));

    await expect(store.run({ ...key, sessionId: "s2" }, async () => ({}))).rejects.toBeInstanceOf(
      CommandIdConflictError,
    );
    await expect(store.run({ ...key, route: "sessions.queuePendingInput" }, async () => ({}))).rejects.toBeInstanceOf(
      CommandIdConflictError,
    );
  });

  it("prunes receipts older than the TTL", async () => {
    let now = 1_000;
    const { store } = newStore(() => now);
    await store.run(key, async () => ({ ok: true }));
    now += 10_000;
    store.prune(5_000);

    const execute = vi.fn(async () => ({ ok: "again" }));
    await expect(store.run(key, execute)).resolves.toEqual({ ok: "again" });
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
