import { describe, expect, it, vi } from "bun:test";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { createTurnRouter } from "../src/host/providerDrivers";
import { SessionBusyError } from "../src/host/sessionBusy";
import { TurnCoordinator } from "../src/host/turnCoordinator";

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
