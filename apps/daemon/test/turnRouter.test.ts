import { describe, expect, it, vi } from "bun:test";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { PiProviderExecutionPort } from "../src/host/pi-provider-execution";
import { createTurnRouter } from "../src/host/providerDrivers";
import { TurnCoordinator } from "../src/host/turnCoordinator";

type PiArgs = ConstructorParameters<typeof PiProviderExecutionPort>;
type RouterDriver = Awaited<ReturnType<Parameters<typeof createTurnRouter>[0]["driverFor"]>>;

const newCoordinator = () => {
  const coordinator = new TurnCoordinator({
    sessionRepository: { setSessionStatus: async () => undefined },
    eventPublisher: { publish: vi.fn() },
  });
  const drained = vi.fn();
  coordinator.setSettledHandler(drained);
  return { coordinator, drained };
};

describe("turn router", () => {
  it("runs a STOP issued during a starting send after it, so it cancels that turn", async () => {
    const { coordinator, drained } = newCoordinator();
    const order: Array<string> = [];
    let finishStart!: () => void;
    const startGate = new Promise<void>((resolve) => {
      finishStart = resolve;
    });
    let handle: ReturnType<TurnCoordinator["begin"]> | null = null;
    const port = {
      sendMessage: async (sessionId: string) => {
        handle = coordinator.begin(sessionId);
        order.push("send:reserved");
        await startGate; // worker spawn / undo snapshot
        await coordinator.markRunning(handle);
        order.push("send:running");
        return { requestId: "r", messageId: "m" };
      },
      cancelGeneration: async (sessionId: string) => {
        order.push(`cancel:state=${coordinator.state(sessionId)}`);
        coordinator.suppressDrain(sessionId);
      },
      steerActiveTurn: async () => undefined,
      respondToolInteraction: async () => ({ handledInline: true }),
    };
    const router = createTurnRouter({
      driverFor: async () => unsafeCoerce<RouterDriver>({ port, capabilities: { compact: true } }),
      coordinator,
    });

    const send = router.sendMessage("s1", "hello");
    await Bun.sleep(0);
    expect(router.isTurnBusy("s1")).toBe(true);
    const cancel = router.cancelGeneration("s1");
    await Bun.sleep(0);
    expect(order).toEqual(["send:reserved"]);

    finishStart();
    await Promise.all([send, cancel]);
    expect(order).toEqual(["send:reserved", "send:running", "cancel:state=running"]);

    await coordinator.settle(handle!, { ok: true });
    expect(drained).not.toHaveBeenCalled();
  });
});

describe("Pi port on the coordinator", () => {
  const piPort = (coordinator: TurnCoordinator, written: Array<unknown>) => {
    const port = new PiProviderExecutionPort(
      unsafeCoerce<PiArgs[0]>({}),
      unsafeCoerce<PiArgs[1]>({}),
      unsafeCoerce<PiArgs[2]>({}),
      unsafeCoerce<PiArgs[3]>({ publish: vi.fn(), subscribe: vi.fn() }),
      { listTools: async () => [], callTool: async () => ({ content: [] }) },
      "C:/tmp/argos-workspace",
      undefined,
      coordinator,
    );
    const process = {
      stdin: { destroyed: false, writableEnded: false, write: (line: string) => written.push(JSON.parse(line)) },
    };
    unsafeCoerce<{ workers: Map<string, unknown> }>(port).workers.set("s1", {
      process,
      turn: { commandId: "c1", requestId: "r1", messageId: "m1", blocks: [] },
    });
    return port;
  };

  it("a stopped turn does not drain the queue when it settles", async () => {
    const { coordinator, drained } = newCoordinator();
    const written: Array<unknown> = [];
    const port = piPort(coordinator, written);
    const handle = coordinator.begin("s1");
    await coordinator.markRunning(handle);

    await port.cancelGeneration("s1");
    await coordinator.settle(handle, { ok: true });

    expect(written).toEqual([{ type: "abort", id: "c1" }]);
    expect(drained).not.toHaveBeenCalled();
  });

  it("a turn that was not stopped drains when it settles", async () => {
    const { coordinator, drained } = newCoordinator();
    const port = piPort(coordinator, []);
    port.setTurnSettledHandler(drained);
    const handle = coordinator.begin("s1");
    await coordinator.markRunning(handle);

    await coordinator.settle(handle, { ok: true });

    expect(drained).toHaveBeenCalledWith("s1");
  });
});
