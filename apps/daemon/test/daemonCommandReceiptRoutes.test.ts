import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "bun:test";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { chatSendMessageRoute, sessionsQueuePendingInputRoute } from "@argos/shared-contracts/routes";
import { createDaemonDispatcher } from "../src/dispatch/daemonDispatcher";
import { COMMAND_RECEIPTS_DDL, CommandReceiptStore } from "../src/host/commandReceipts";
import { DaemonConfigPresenter } from "../src/host/daemonConfigPresenter";

type DispatcherArgs = Parameters<typeof createDaemonDispatcher>;
/** Position of the trailing `commandReceipts` parameter. */
const RECEIPTS_ARG = 23;

const withDispatcher = async (
  deps: { sessionRepository: Record<string, unknown>; providerExecutionPort: Record<string, unknown> },
  run: (dispatcher: ReturnType<typeof createDaemonDispatcher>) => Promise<void>,
) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "argos-daemon-receipts-"));
  try {
    const db = new Database(":memory:");
    db.exec(COMMAND_RECEIPTS_DDL);
    const args: Array<unknown> = new Array(RECEIPTS_ARG + 1).fill(undefined);
    args[0] = new DaemonConfigPresenter(path.join(root, "config"), path.join(root, "data"));
    args[1] = { publish: vi.fn() };
    args[2] = deps.sessionRepository;
    args[3] = deps.providerExecutionPort;
    args[RECEIPTS_ARG] = new CommandReceiptStore(db);
    // The dispatcher takes ~24 wide collaborators; these routes touch only the ones set above.
    await run(createDaemonDispatcher(...unsafeCoerce<DispatcherArgs>(args)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

describe("command receipts on routes", () => {
  it("a retried chat.sendMessage with the same commandId starts one turn", async () => {
    const sendMessage = vi.fn(async () => ({ requestId: "r1", messageId: "m1" }));
    await withDispatcher(
      {
        sessionRepository: { queuePendingInput: vi.fn() },
        providerExecutionPort: { sendMessage, getActiveGeneration: () => null, isTurnBusy: () => false },
      },
      async (dispatcher) => {
        const input = { sessionId: "s1", content: "hello", commandId: "cmd-00000001" };
        const first = await dispatcher(chatSendMessageRoute.name, input);
        const retry = await dispatcher(chatSendMessageRoute.name, input);

        expect(first).toEqual({ accepted: true, requestId: "r1", messageId: "m1" });
        expect(retry).toEqual(first);
        expect(sendMessage).toHaveBeenCalledTimes(1);

        // Without a commandId every call runs, as before.
        await dispatcher(chatSendMessageRoute.name, { sessionId: "s1", content: "hello" });
        expect(sendMessage).toHaveBeenCalledTimes(2);
      },
    );
  });

  it("a retried queuePendingInput replays the queued item instead of queuing twice", async () => {
    const item = {
      id: "item-1",
      sessionId: "s1",
      mode: "queue",
      state: "pending",
      payload: { text: "next", files: [] },
      queueOrder: 0,
      claimedAt: null,
      consumedAt: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const queuePendingInput = vi.fn(async () => item);
    await withDispatcher(
      {
        sessionRepository: { queuePendingInput, resumePendingQueue: vi.fn(async () => undefined) },
        providerExecutionPort: {},
      },
      async (dispatcher) => {
        const input = { sessionId: "s1", content: { text: "next" }, commandId: "cmd-00000002" };
        const first = await dispatcher(sessionsQueuePendingInputRoute.name, input);
        const retry = await dispatcher(sessionsQueuePendingInputRoute.name, input);

        expect(retry).toEqual(first);
        expect(queuePendingInput).toHaveBeenCalledTimes(1);
      },
    );
  });
});
