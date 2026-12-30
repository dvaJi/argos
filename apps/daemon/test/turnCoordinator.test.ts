import { describe, expect, it, vi } from "bun:test";
import { KeyedLock, TurnCoordinator } from "../src/host/turnCoordinator";
import { SessionBusyError } from "../src/host/sessionBusy";

const setup = (options: { active?: boolean } = {}) => {
  const log: Array<string> = [];
  const setSessionStatus = vi.fn(async (_sessionId: string, status: string) => {
    log.push(`status:${status}`);
  });
  const publish = vi.fn((_name: string, payload: { status: string; reason?: string }) => {
    log.push(`publish:${payload.status}:${payload.reason}`);
  });
  const coordinator = new TurnCoordinator({
    sessionRepository: { setSessionStatus, isActiveSession: async () => options.active === true },
    eventPublisher: { publish },
  });
  const drained: Array<string> = [];
  coordinator.setSettledHandler((sessionId) => {
    log.push(`drain:busy=${coordinator.isBusy(sessionId)}`);
    drained.push(sessionId);
  });
  return { coordinator, log, drained, setSessionStatus };
};

describe("TurnCoordinator", () => {
  it("reserves one turn per session and rejects a second", () => {
    const { coordinator } = setup();
    const handle = coordinator.begin("s1");
    expect(coordinator.state("s1")).toBe("starting");
    expect(() => coordinator.begin("s1")).toThrow(SessionBusyError);
    expect(() => coordinator.begin("s2")).not.toThrow();
    coordinator.abandon(handle);
    expect(coordinator.isBusy("s1")).toBe(false);
  });

  it("writes generating, then done, removes the turn, and only then drains", async () => {
    const { coordinator, log, drained } = setup();
    const handle = coordinator.begin("s1");
    await coordinator.markRunning(handle);
    await coordinator.settle(handle, { ok: true });

    expect(log).toEqual([
      "status:generating",
      "publish:generating:generation-started",
      "status:done",
      "publish:done:generation-completed",
      "drain:busy=false",
    ]);
    expect(drained).toEqual(["s1"]);
    expect(coordinator.isBusy("s1")).toBe(false);
  });

  it("reads blocked while a prompt is open, and generating again once answered", async () => {
    const { coordinator, log } = setup();
    const handle = coordinator.begin("s1");
    await coordinator.markRunning(handle);
    await coordinator.setWaitingForUser(handle, true);
    await coordinator.setWaitingForUser(handle, true);
    expect(coordinator.isBusy("s1")).toBe(true);
    await coordinator.setWaitingForUser(handle, false);

    expect(log).toEqual([
      "status:generating",
      "publish:generating:generation-started",
      "status:blocked",
      "publish:blocked:waiting-for-user",
      "status:generating",
      "publish:generating:user-answered",
    ]);
  });

  it("ignores a prompt of a turn that settled or was replaced", async () => {
    const { coordinator, log } = setup();
    const old = coordinator.begin("s1");
    await coordinator.markRunning(old);
    await coordinator.setWaitingForUser(old, true);
    await coordinator.settle(old, { ok: false, reason: "cancelled" });
    const next = coordinator.begin("s1");
    await coordinator.markRunning(next);
    log.length = 0;
    await coordinator.setWaitingForUser(old, false);
    await coordinator.setWaitingForUser(old, true);
    expect(log).toEqual([]);
  });

  it("settles to idle when the session is open and to error on failure", async () => {
    const open = setup({ active: true });
    const first = open.coordinator.begin("s1");
    await open.coordinator.markRunning(first);
    await open.coordinator.settle(first, { ok: true });
    expect(open.log).toContain("status:idle");

    const failing = setup();
    const second = failing.coordinator.begin("s1");
    await failing.coordinator.markRunning(second);
    await failing.coordinator.settle(second, { ok: false, reason: "auth-required" });
    expect(failing.log).toContain("publish:error:auth-required");
    expect(failing.drained).toEqual([]);
  });

  it("ignores a late settle from a detached turn", async () => {
    const { coordinator, log, drained } = setup();
    const old = coordinator.begin("s1");
    await coordinator.markRunning(old);
    coordinator.detach(old);
    const steer = coordinator.begin("s1");
    await coordinator.markRunning(steer);
    log.length = 0;

    await coordinator.settle(old, { ok: true });

    expect(log).toEqual([]);
    expect(drained).toEqual([]);
    expect(coordinator.isCurrent(steer)).toBe(true);
    expect(coordinator.state("s1")).toBe("running");
  });

  it("scopes drain suppression to the turn it was set on", async () => {
    const { coordinator, drained } = setup();
    const stopped = coordinator.begin("s1");
    await coordinator.markRunning(stopped);
    coordinator.suppressDrain("s1");
    await coordinator.settle(stopped, { ok: true });
    expect(drained).toEqual([]);

    const next = coordinator.begin("s1");
    await coordinator.markRunning(next);
    await coordinator.settle(next, { ok: true });
    expect(drained).toEqual(["s1"]);
  });

  it("rejects illegal transitions without throwing", async () => {
    const { coordinator, setSessionStatus } = setup();
    const handle = coordinator.begin("s1");
    await coordinator.markRunning(handle);
    setSessionStatus.mockClear();

    await coordinator.markRunning(handle);

    expect(setSessionStatus).not.toHaveBeenCalled();
    expect(coordinator.state("s1")).toBe("running");
  });

  it("release frees a turn that exited without settling, and is a no-op after settle", async () => {
    const { coordinator, log, drained } = setup();
    const crashed = coordinator.begin("s1");
    await coordinator.markRunning(crashed);
    await coordinator.release(crashed);
    expect(coordinator.isBusy("s1")).toBe(false);
    expect(log).toContain("publish:error:generation-failed");

    const settled = coordinator.begin("s1");
    await coordinator.markRunning(settled);
    await coordinator.settle(settled, { ok: true });
    log.length = 0;
    await coordinator.release(settled);
    expect(log).toEqual([]);
    // The crashed turn failed, so only the successful one drained.
    expect(drained.length).toBe(1);

    const starting = coordinator.begin("s1");
    await coordinator.release(starting);
    expect(coordinator.isBusy("s1")).toBe(false);
  });

  it("still frees the turn when the status write throws", async () => {
    const coordinator = new TurnCoordinator({
      sessionRepository: {
        setSessionStatus: async (_sessionId: string, status: string) => {
          if (status !== "generating") {
            throw new Error("db closed");
          }
        },
      },
      eventPublisher: { publish: vi.fn() },
    });
    const handle = coordinator.begin("s1");
    await coordinator.markRunning(handle);
    await expect(coordinator.settle(handle, { ok: true })).rejects.toThrow("db closed");
    expect(coordinator.isBusy("s1")).toBe(false);
  });
});

describe("TurnCoordinator lock and drain", () => {
  it("a settle inside a locked steer does not deadlock on the drain's locked send", async () => {
    const coordinator = new TurnCoordinator({
      sessionRepository: { setSessionStatus: async () => undefined },
      eventPublisher: { publish: vi.fn() },
    });
    const order: Array<string> = [];
    // Like the daemon's drain: fire-and-forget into a locked send.
    coordinator.setSettledHandler((sessionId) => {
      void coordinator.withSessionLock(sessionId, async () => {
        order.push("drained-send");
      });
    });
    const old = coordinator.begin("s1");
    await coordinator.markRunning(old);

    // A steer holds the lock while it waits for the interrupted turn to settle.
    await coordinator.withSessionLock("s1", async () => {
      await coordinator.settle(old, { ok: true });
      order.push("steer-done");
    });
    await coordinator.withSessionLock("s1", async () => undefined);

    expect(order).toEqual(["steer-done", "drained-send"]);
  });
});

describe("KeyedLock", () => {
  it("runs work for one key in order and other keys concurrently", async () => {
    const lock = new KeyedLock();
    const order: Array<string> = [];
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = lock.run("a", async () => {
      order.push("a1:start");
      await gate;
      order.push("a1:end");
    });
    const second = lock.run("a", async () => {
      order.push("a2");
    });
    const other = lock.run("b", async () => {
      order.push("b");
    });

    await other;
    expect(order).toEqual(["a1:start", "b"]);
    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(["a1:start", "b", "a1:end", "a2"]);
    expect(lock.isLocked("a")).toBe(false);
  });

  it("keeps the chain going after a failure", async () => {
    const lock = new KeyedLock();
    await expect(
      lock.run("a", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(lock.run("a", async () => "ok")).resolves.toBe("ok");
  });
});
