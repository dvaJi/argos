import { Database } from "bun:sqlite";
import { describe, expect, it, vi } from "bun:test";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { BunSessionRepository } from "../src/host/bun-session-repository";
import { DaemonShuttingDownError, TurnCoordinator } from "../src/host/turnCoordinator";
import { autoContinueAtBoot, drainQueuedAtBoot, recoverAtBoot } from "../src/host/bootRecovery";

/** Restart recovery (docs/issues/restart-recovery). */

const newRepo = () => {
  const db = new Database(":memory:");
  const repo = new BunSessionRepository(unsafeCoerce<ConstructorParameters<typeof BunSessionRepository>[0]>(db));
  const seedSession = (sessionId: string, generationStatus: string) =>
    db.run(
      `INSERT INTO daemon_sessions (id, agent_id, title, status, generation_status, created_at, updated_at)
       VALUES (?, 'argos', 'Test', 'idle', ?, ?, ?)`,
      [sessionId, generationStatus, Date.now(), Date.now()],
    );
  const addAssistant = (sessionId: string, blocks: Array<Record<string, unknown>>) => {
    const id = `msg-${sessionId}`;
    db.run(
      `INSERT INTO daemon_messages (id, session_id, role, content, created_at, updated_at, metadata, status, is_context_edge, trace_count)
       VALUES (?, ?, 'assistant', ?, ?, ?, '{}', 'sent', 0, 0)`,
      [id, sessionId, JSON.stringify(blocks), Date.now(), Date.now()],
    );
    return id;
  };
  const blocksOf = (messageId: string) =>
    JSON.parse(
      (db.prepare("SELECT content FROM daemon_messages WHERE id = ?").get(messageId) as { content: string }).content,
    ) as Array<Record<string, unknown>>;
  const pendingCount = (sessionId: string) =>
    (db.prepare("SELECT COUNT(*) AS n FROM daemon_pending_inputs WHERE session_id = ?").get(sessionId) as { n: number })
      .n;
  return { repo, seedSession, addAssistant, blocksOf, pendingCount };
};

const newCoordinator = () => {
  const coordinator = new TurnCoordinator({
    sessionRepository: { setSessionStatus: vi.fn(async () => undefined), isActiveSession: async () => false },
    eventPublisher: { publish: vi.fn() },
  });
  const drained: Array<string> = [];
  coordinator.setSettledHandler((sessionId) => {
    drained.push(sessionId);
  });
  return { coordinator, drained };
};

describe("boot recovery", () => {
  it("recovers a session blocked on a prompt and makes the dead prompt unanswerable", async () => {
    const { repo, seedSession, addAssistant, blocksOf } = newRepo();
    seedSession("s1", "blocked");
    const messageId = addAssistant("s1", [
      { type: "content", content: "Let me edit that file.", status: "success", timestamp: 1 },
      {
        type: "action",
        action_type: "tool_call_permission",
        status: "pending",
        timestamp: 2,
        extra: { needsUserAction: true, toolName: "edit" },
      },
    ]);

    expect(await repo.recoverInterruptedTurns()).toEqual(["s1"]);

    const [content, prompt] = blocksOf(messageId);
    expect(content.content).toBe("Let me edit that file.");
    expect(prompt.status).toBe("error");
    expect(prompt.extra).toEqual({ needsUserAction: false, toolName: "edit" });
  });

  it("lists sessions that still have queued inputs", async () => {
    const { repo, seedSession } = newRepo();
    seedSession("s1", "idle");
    seedSession("s2", "idle");
    seedSession("s3", "idle");
    await repo.queuePendingInput("s1", { text: "first" });
    await repo.queuePendingInput("s1", { text: "second" });
    await repo.queuePendingInput("s3", { text: "third" });

    expect(repo.listSessionsWithPendingInputs().sort()).toEqual(["s1", "s3"]);
  });
});

describe("shutdown", () => {
  it("starts no turn and drains nothing once shutdown begins", async () => {
    const { coordinator, drained } = newCoordinator();
    const running = coordinator.begin("s1");
    await coordinator.markRunning(running);

    coordinator.beginShutdown();
    // Stopping the provider makes the running turn settle successfully.
    await coordinator.settle(running, { ok: true });

    expect(drained).toEqual([]);
    expect(() => coordinator.begin("s2")).toThrow(DaemonShuttingDownError);
  });

  it("keeps a queued input when a drain races shutdown", async () => {
    const { repo, seedSession, pendingCount } = newRepo();
    const { coordinator } = newCoordinator();
    seedSession("s1", "idle");
    await repo.queuePendingInput("s1", { text: "after restart" });
    repo.setPendingQueueSender(async (sessionId) => coordinator.begin(sessionId));

    coordinator.beginShutdown();
    await repo.resumePendingQueue("s1");

    expect(pendingCount("s1")).toBe(1);
  });
});

describe("boot sequence", () => {
  it("reconciles claimed inputs before recovering turns, then drains all but interrupted sessions", async () => {
    const calls: Array<string> = [];
    const repo = {
      reconcileClaimedInputs: () => {
        calls.push("reconcile");
        return { delivered: 0, restored: 1 };
      },
      recoverInterruptedTurns: async () => {
        calls.push("recover");
        return ["crashed"];
      },
      listSessionsWithPendingInputs: () => ["crashed", "idle-with-queue"],
    };

    const { interrupted } = await recoverAtBoot(repo);
    const drained: Array<string> = [];
    drainQueuedAtBoot(repo, interrupted, (sessionId) => drained.push(sessionId));

    expect(calls).toEqual(["reconcile", "recover"]);
    expect(drained).toEqual(["idle-with-queue"]);
  });
});

describe("opt-in auto-continue of interrupted turns", () => {
  const seedUser = (repo: BunSessionRepository, sessionId: string, commandId?: string) =>
    repo.addMessage(sessionId, "user", JSON.stringify({ text: "work" }), commandId ? { commandId } : undefined);

  it("sends one tagged continue message per interrupted session", async () => {
    const { repo, seedSession } = newRepo();
    seedSession("s1", "error");
    await seedUser(repo, "s1");
    const sent: Array<{ sessionId: string; input: Record<string, unknown> }> = [];

    const continued = await autoContinueAtBoot(repo, ["s1"], async (sessionId, input) => {
      sent.push({ sessionId, input: unsafeCoerce<Record<string, unknown>>(input) });
    });

    expect(continued).toEqual(["s1"]);
    expect(sent[0]?.input).toEqual(
      expect.objectContaining({
        provenance: { trust: "owner", runKind: "user" },
        delivery: { commandId: expect.stringMatching(/^auto-continue:/) },
      }),
    );
  });

  it("does not continue a turn that was itself an auto-continue, and survives a failed send", async () => {
    const { repo, seedSession } = newRepo();
    seedSession("looping", "error");
    await seedUser(repo, "looping", "auto-continue:previous");
    seedSession("broken", "error");
    await seedUser(repo, "broken");
    const send = vi.fn(async (sessionId: string) => {
      if (sessionId === "broken") {
        throw new Error("provider gone");
      }
    });

    expect(await autoContinueAtBoot(repo, ["looping", "broken"], send)).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("broken", expect.anything());
  });

  it("never continues a restricted session (untrusted outside events)", async () => {
    const { repo, seedSession } = newRepo();
    seedSession("outside", "error");
    await seedUser(repo, "outside");
    await repo.setRestricted("outside", true);
    const send = vi.fn(async () => undefined);

    expect(await autoContinueAtBoot(repo, ["outside"], send)).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});
