import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "bun:test";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { createDaemonDispatcher } from "../src/dispatch/daemonDispatcher";
import { DaemonConfigPresenter } from "../src/host/daemonConfigPresenter";
import { chatSendMessageRoute, sessionsQueuePendingInputRoute } from "@argos/shared-contracts/routes";
import { SessionBusyError } from "../src/host/sessionBusy";

type DispatcherArgs = Parameters<typeof createDaemonDispatcher>;

describe("daemon queue pending input", () => {
  it("kicks the drain after queuing so an item queued just after a turn settled still runs", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "argos-daemon-queue-drain-"));
    try {
      const configPresenter = new DaemonConfigPresenter(path.join(root, "config"), path.join(root, "data"));
      const item = {
        id: "item-1",
        sessionId: "session-1",
        mode: "queue",
        state: "pending",
        payload: { text: "next", files: [] },
        queueOrder: 0,
        claimedAt: null,
        consumedAt: null,
        createdAt: 1,
        updatedAt: 1,
      };
      const calls: Array<string> = [];
      const sessionRepository = {
        queuePendingInput: vi.fn(async () => {
          calls.push("queue");
          return item;
        }),
        resumePendingQueue: vi.fn(async () => {
          calls.push("resume");
        }),
      };
      // The dispatcher takes the full repository; this route only touches these two methods.
      const dispatcher = createDaemonDispatcher(
        unsafeCoerce<DispatcherArgs[0]>(configPresenter),
        undefined,
        unsafeCoerce<DispatcherArgs[2]>(sessionRepository),
      );

      await expect(
        dispatcher(sessionsQueuePendingInputRoute.name, { sessionId: "session-1", content: { text: "next" } }),
      ).resolves.toEqual({ item: expect.objectContaining({ id: "item-1" }) });
      expect(calls).toEqual(["queue", "resume"]);
      expect(sessionRepository.resumePendingQueue).toHaveBeenCalledWith("session-1");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("queues a chat message sent to a busy session instead of failing it", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "argos-daemon-busy-send-"));
    try {
      const configPresenter = new DaemonConfigPresenter(path.join(root, "config"), path.join(root, "data"));
      const queuePendingInput = vi.fn(async () => ({ id: "item-2" }));
      const sessionRepository = { queuePendingInput, resumePendingQueue: vi.fn(async () => undefined) };
      const providerExecutionPort = {
        // The client thought the session was idle, but a queued turn had just started.
        getActiveGeneration: () => null,
        sendMessage: vi.fn(async () => {
          throw new SessionBusyError("session-1");
        }),
      };
      const dispatcher = createDaemonDispatcher(
        unsafeCoerce<DispatcherArgs[0]>(configPresenter),
        unsafeCoerce<DispatcherArgs[1]>({ publish: vi.fn() }),
        unsafeCoerce<DispatcherArgs[2]>(sessionRepository),
        unsafeCoerce<DispatcherArgs[3]>(providerExecutionPort),
        unsafeCoerce<DispatcherArgs[4]>(undefined),
        unsafeCoerce<DispatcherArgs[5]>(undefined),
      );

      await expect(
        dispatcher(chatSendMessageRoute.name, { sessionId: "session-1", content: "hello" }),
      ).resolves.toEqual({ accepted: true, requestId: null, messageId: null, queued: true, pendingInputId: "item-2" });
      expect(queuePendingInput).toHaveBeenCalledWith("session-1", { text: "hello" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
