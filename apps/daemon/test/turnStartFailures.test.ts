import { Database } from "bun:sqlite";
import { describe, expect, it, vi } from "bun:test";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { BunSessionRepository } from "../src/host/bun-session-repository";
import { createTurnRouter } from "../src/host/providerDrivers";
import { SessionBusyError } from "../src/host/sessionBusy";
import { DaemonShuttingDownError, TurnCoordinator } from "../src/host/turnCoordinator";

type RouterDriver = Awaited<ReturnType<Parameters<typeof createTurnRouter>[0]["driverFor"]>>;

describe("a start that fails after markRunning", () => {
  it("does not leave the session busy when the running status write fails", async () => {
    const statuses: Array<string> = [];
    let failWrites = true;
    const coordinator = new TurnCoordinator({
      sessionRepository: {
        setSessionStatus: async (_sessionId: string, status: string) => {
          if (failWrites) {
            throw new Error("database is locked");
          }
          statuses.push(status);
        },
      },
      eventPublisher: { publish: vi.fn() },
    });
    const handle = coordinator.begin("s1");

    await expect(coordinator.markRunning(handle)).rejects.toThrow("database is locked");
    expect(coordinator.state("s1")).toBe("running");

    // What the providers' start-failure path now does.
    failWrites = false;
    await coordinator.release(handle);

    expect(coordinator.isBusy("s1")).toBe(false);
    expect(statuses).toEqual(["error"]);
  });
});

describe("retry under the session lock", () => {
  const setup = () => {
    const coordinator = new TurnCoordinator({
      sessionRepository: { setSessionStatus: async () => undefined },
      eventPublisher: { publish: vi.fn() },
    });
    const order: Array<string> = [];
    const port = {
      sendMessage: async (sessionId: string, content: unknown) => {
        coordinator.begin(sessionId); // real ports reserve before writing anything
        order.push(`send:${JSON.stringify(content)}`);
        return { requestId: "r", messageId: "m" };
      },
      cancelGeneration: async () => undefined,
      steerActiveTurn: async () => undefined,
      respondToolInteraction: async () => ({ handledInline: true }),
    };
    const router = createTurnRouter({
      driverFor: async () => unsafeCoerce<RouterDriver>({ port, capabilities: { compact: true } }),
      coordinator,
    });
    return { coordinator, router, order };
  };

  it("keeps another send out until the rewrite and the retried send are done", async () => {
    const { router, order } = setup();
    let finishRewrite!: () => void;
    const rewriting = new Promise<void>((resolve) => {
      finishRewrite = resolve;
    });

    const retry = router.sendPrepared("s1", async () => {
      order.push("rewrite:start");
      await rewriting;
      order.push("rewrite:done");
      return { text: "retried" };
    });
    await Bun.sleep(0);
    const other = router.sendMessage("s1", { text: "other" });
    await Bun.sleep(0);
    expect(order).toEqual(["rewrite:start"]);

    finishRewrite();
    await retry;
    // The retry's turn is now running, so the other send is refused, not interleaved.
    await expect(other).rejects.toBeInstanceOf(SessionBusyError);
    expect(order).toEqual(["rewrite:start", "rewrite:done", 'send:{"text":"retried"}']);
  });

  it("refuses before rewriting anything while a turn runs", async () => {
    const { coordinator, router } = setup();
    coordinator.begin("s1");
    const prepare = vi.fn(async () => ({ text: "retried" }));

    await expect(router.sendPrepared("s1", prepare)).rejects.toBeInstanceOf(SessionBusyError);
    expect(prepare).not.toHaveBeenCalled();
  });
});

describe("retry that cannot start", () => {
  const setup = (sendMessage: (sessionId: string, content: unknown) => Promise<unknown>) => {
    const coordinator = new TurnCoordinator({
      sessionRepository: { setSessionStatus: async () => undefined },
      eventPublisher: { publish: vi.fn() },
    });
    const port = {
      sendMessage,
      cancelGeneration: async () => undefined,
      steerActiveTurn: async () => undefined,
      respondToolInteraction: async () => ({ handledInline: true }),
    };
    const router = createTurnRouter({
      driverFor: async () => unsafeCoerce<RouterDriver>({ port, capabilities: { compact: true } }),
      coordinator,
    });
    return { coordinator, router };
  };

  it("refuses before rewriting anything once shutdown has begun", async () => {
    const { coordinator, router } = setup(async () => ({ requestId: "r", messageId: "m" }));
    coordinator.beginShutdown();
    const prepare = vi.fn(async () => ({ text: "retried" }));

    await expect(router.sendPrepared("s1", prepare)).rejects.toBeInstanceOf(DaemonShuttingDownError);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("rolls the rewrite back when the send fails to start", async () => {
    const { coordinator, router } = setup(async (sessionId) => {
      coordinator.begin(sessionId); // throws: shutdown began during the rewrite
      return { requestId: "r", messageId: "m" };
    });
    const rollback = vi.fn(async () => undefined);

    await expect(
      router.sendPrepared(
        "s1",
        async () => {
          coordinator.beginShutdown();
          return { text: "retried" };
        },
        rollback,
      ),
    ).rejects.toBeInstanceOf(DaemonShuttingDownError);
    expect(rollback).toHaveBeenCalledTimes(1);
  });
});

describe("prepareRetry rollback", () => {
  const newRepo = () => {
    const db = new Database(":memory:");
    const repo = new BunSessionRepository(unsafeCoerce<ConstructorParameters<typeof BunSessionRepository>[0]>(db));
    db.run(
      `INSERT INTO daemon_sessions (id, agent_id, title, status, generation_status, created_at, updated_at)
       VALUES ('s1', 'argos', 'Test', 'idle', 'idle', 1, 1)`,
    );
    const add = (id: string, role: string, content: string, createdAt: number, status = "sent") =>
      db.run(
        `INSERT INTO daemon_messages (id, session_id, role, content, created_at, updated_at, metadata, status, is_context_edge, trace_count)
         VALUES (?, 's1', ?, ?, ?, ?, '{"k":1}', ?, 0, 2)`,
        [id, role, content, createdAt, createdAt, status],
      );
    add("u1", "user", JSON.stringify({ text: "first" }), 10);
    add("a1", "assistant", "[]", 11);
    add("u2", "user", JSON.stringify({ text: "second" }), 20);
    add("a2", "assistant", '[{"type":"content","content":"partial"}]', 21, "error");
    const rows = () => db.prepare("SELECT * FROM daemon_messages WHERE session_id = 's1' ORDER BY created_at").all();
    return { db, repo, rows, add };
  };

  it("restores the deleted rows exactly when nothing was written after the rewrite", async () => {
    const { repo, rows } = newRepo();
    const before = rows();

    const prepared = await repo.prepareRetry("s1", "a2");
    expect(prepared.input.text).toBe("second");
    expect(rows()).toHaveLength(2);

    await prepared.rollback();
    expect(rows()).toEqual(before);
  });

  it("keeps a user message ahead of a reply with the same timestamp after a restore", async () => {
    const { repo, rows, add } = newRepo();
    // Insert order differs from id order on purpose: "z" sorts after "b".
    add("z-user", "user", JSON.stringify({ text: "third" }), 40);
    add("b-reply", "assistant", "[]", 40);

    const prepared = await repo.prepareRetry("s1", "b-reply");
    expect(prepared.input.text).toBe("third");
    expect(rows()).toHaveLength(4);
    await prepared.rollback();

    const ids = (await repo.listMessages("s1")).map((message) => message.id);
    expect(ids).toEqual(["u1", "a1", "u2", "a2", "z-user", "b-reply"]);
  });

  it("keeps the new attempt when the failed turn already wrote its user message", async () => {
    const { repo, rows, add } = newRepo();

    const prepared = await repo.prepareRetry("s1", "u2");
    add("u3", "user", JSON.stringify({ text: "second" }), 30);
    await prepared.rollback();

    expect(rows().map((row) => (row as { id: string }).id)).toEqual(["u1", "a1", "u3"]);
  });
});
