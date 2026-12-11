import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "bun:test";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import type { SendMessageInput } from "@argos/shared/types/agent-interface";
import { chatSendMessageRoute } from "@argos/shared-contracts/routes";
import { createDaemonDispatcher } from "../src/dispatch/daemonDispatcher";
import { BunSessionRepository } from "../src/host/bun-session-repository";
import { COMMAND_RECEIPTS_DDL, CommandReceiptStore } from "../src/host/commandReceipts";
import { DaemonConfigPresenter } from "../src/host/daemonConfigPresenter";

/** A crash mid-send must neither lose nor duplicate it (docs/issues/restart-recovery). */

const newRepo = () => {
  const db = new Database(":memory:");
  const repo = new BunSessionRepository(unsafeCoerce<ConstructorParameters<typeof BunSessionRepository>[0]>(db));
  db.run(
    `INSERT INTO daemon_sessions (id, agent_id, title, status, generation_status, created_at, updated_at)
     VALUES ('s1', 'argos', 'Test', 'idle', 'idle', 1, 1)`,
  );
  const rowState = (id: string) =>
    (db.prepare("SELECT state FROM daemon_pending_inputs WHERE id = ?").get(id) as { state: string } | null)?.state ??
    null;
  return { db, repo, rowState };
};

describe("pending input delivery", () => {
  it("claims the row while delivering, tags the send, and deletes it once delivered", async () => {
    const { repo, rowState } = newRepo();
    const item = await repo.queuePendingInput("s1", { text: "next" });
    let seen: SendMessageInput | null = null;

    await repo.consumePendingInput("s1", item.id, async (input) => {
      seen = input;
      expect(rowState(item.id)).toBe("claimed");
      expect(await repo.listPendingInputs("s1")).toEqual([]);
      expect(repo.listSessionsWithPendingInputs()).toEqual([]);
    });

    expect(seen).toEqual(expect.objectContaining({ text: "next", delivery: { pendingInputId: item.id } }));
    expect(rowState(item.id)).toBeNull();
  });

  it("restores a failed delivery to the front of the queue", async () => {
    const { repo } = newRepo();
    const first = await repo.queuePendingInput("s1", { text: "first" });
    await repo.queuePendingInput("s1", { text: "second" });

    await expect(
      repo.consumePendingInput("s1", first.id, async () => {
        throw new Error("provider down");
      }),
    ).rejects.toThrow("provider down");

    const queue = await repo.listPendingInputs("s1");
    expect(queue.map((entry) => [entry.payload.text, entry.state, entry.queueOrder])).toEqual([
      ["first", "pending", 0],
      ["second", "pending", 1],
    ]);
  });

  it("does not restore a delivery that failed after its message was written", async () => {
    const { repo, rowState } = newRepo();
    const item = await repo.queuePendingInput("s1", { text: "next" });

    await expect(
      repo.consumePendingInput("s1", item.id, async (input) => {
        await repo.addMessage("s1", "user", JSON.stringify({ text: input.text }), { ...input.delivery });
        throw new Error("worker failed to start");
      }),
    ).rejects.toThrow();

    expect(rowState(item.id)).toBeNull();
  });

  it("reconciles rows a crash left claimed: delivered ones go, the rest come back", async () => {
    const { db, repo, rowState } = newRepo();
    const delivered = await repo.queuePendingInput("s1", { text: "was sent" });
    const lost = await repo.queuePendingInput("s1", { text: "never sent" });
    db.run("UPDATE daemon_pending_inputs SET state = 'claimed', claimed_at = 5");
    await repo.addMessage("s1", "user", JSON.stringify({ text: "was sent" }), { pendingInputId: delivered.id });

    expect(repo.reconcileClaimedInputs()).toEqual({ delivered: 1, restored: 1 });

    expect(rowState(delivered.id)).toBeNull();
    expect(rowState(lost.id)).toBe("pending");
    expect(repo.listSessionsWithPendingInputs()).toEqual(["s1"]);
  });

  it("keeps the command id on a queued input, so its drained send carries it", async () => {
    const { repo } = newRepo();
    const item = await repo.queuePendingInput("s1", { text: "later", delivery: { commandId: "cmd-00000009" } });
    expect(repo.findPendingInputByCommandId("s1", "cmd-00000009")?.id).toBe(item.id);

    let seen: SendMessageInput | null = null;
    await repo.consumePendingInput("s1", item.id, async (input) => {
      seen = input;
    });
    expect(seen).toEqual(expect.objectContaining({ delivery: { commandId: "cmd-00000009", pendingInputId: item.id } }));
  });
});

it("a drained trigger event stays untrusted", async () => {
  const { repo } = newRepo();
  const provenance = { trust: "untrusted" as const, runKind: "event" as const, eventId: "ev-1" };
  const item = await repo.queuePendingInput("s1", { text: "webhook payload", provenance });

  let seen: SendMessageInput | null = null;
  await repo.consumePendingInput("s1", item.id, async (input) => {
    seen = input;
  });
  expect(seen).toEqual(expect.objectContaining({ provenance }));
});

describe("command receipts after a crash", () => {
  const key = { commandId: "cmd-00000001", sessionId: "s1", route: "chat.sendMessage" };
  /** A receipt left pending by a daemon that died mid-command. */
  const orphanedStore = () => {
    const db = new Database(":memory:");
    db.exec(COMMAND_RECEIPTS_DDL);
    db.run(
      `INSERT INTO daemon_command_receipts (command_id, session_id, route, result_json, created_at)
       VALUES (?, ?, ?, '{"__commandPending":true}', 1)`,
      [key.commandId, key.sessionId, key.route],
    );
    return new CommandReceiptStore(db);
  };

  it("returns what recovery finds instead of running the command again", async () => {
    const store = orphanedStore();
    const execute = vi.fn(async () => ({ fresh: true }));

    await expect(store.run(key, execute, async () => ({ recovered: true }))).resolves.toEqual({ recovered: true });
    await expect(store.run(key, execute)).resolves.toEqual({ recovered: true });
    expect(execute).not.toHaveBeenCalled();
  });

  it("runs the command when recovery finds no trace of it", async () => {
    const store = orphanedStore();
    const execute = vi.fn(async () => ({ fresh: true }));

    await expect(store.run(key, execute, async () => null)).resolves.toEqual({ fresh: true });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("a retried chat.sendMessage whose send landed before the crash starts no second turn", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "argos-daemon-crash-"));
    try {
      const sendMessage = vi.fn(async () => ({ requestId: "r2", messageId: "m2" }));
      const args: Array<unknown> = new Array(24).fill(undefined);
      args[0] = new DaemonConfigPresenter(path.join(root, "config"), path.join(root, "data"));
      args[1] = { publish: vi.fn() };
      args[2] = {
        findUserMessageByTag: (_sessionId: string, tag: string, value: string) =>
          tag === "commandId" && value === key.commandId ? { id: "u1", createdAt: 10, metadata: {} } : null,
        findAssistantMessageAfter: () => "a1",
        findPendingInputByCommandId: () => null,
      };
      args[3] = { sendMessage, getActiveGeneration: () => null, isTurnBusy: () => false };
      args[23] = orphanedStore();
      const dispatcher = createDaemonDispatcher(...unsafeCoerce<Parameters<typeof createDaemonDispatcher>>(args));

      const result = await dispatcher(chatSendMessageRoute.name, {
        sessionId: "s1",
        content: "hello",
        commandId: key.commandId,
      });

      expect(result).toEqual({ accepted: true, requestId: null, messageId: "a1" });
      expect(sendMessage).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
