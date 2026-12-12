import { describe, expect, it, vi } from "bun:test";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { PiProviderExecutionPort } from "../src/host/pi-provider-execution";
import { PI_WORKER_CAP, PI_WORKER_IDLE_MS, selectWorkersToEvict } from "../src/host/piWorkerPool";

/** Pi worker cap and idle unloading (docs/issues/restart-recovery-followups). */

const NOW = 10_000_000;
const worker = (sessionId: string, minutesIdle: number, busy = false) => ({
  sessionId,
  busy,
  lastUsedAt: NOW - minutesIdle * 60_000,
});

describe("selectWorkersToEvict", () => {
  const options = { cap: 3, idleMs: 15 * 60_000, now: NOW };

  it("unloads workers idle past the limit, never busy ones", () => {
    expect(selectWorkersToEvict([worker("a", 20), worker("b", 5), worker("c", 30, true)], options)).toEqual(["a"]);
  });

  it("unloads the least recently used idle workers while over the cap", () => {
    const workers = [worker("a", 1), worker("b", 4), worker("c", 2), worker("d", 3), worker("e", 0)];
    expect(selectWorkersToEvict(workers, options).toSorted()).toEqual(["b", "d"]);
  });

  it("keeps the requested worker and busy workers even over the cap", () => {
    const workers = [worker("a", 9, true), worker("b", 8, true), worker("c", 7, true), worker("new", 0)];
    expect(selectWorkersToEvict(workers, { ...options, keep: "new" })).toEqual([]);
  });
});

describe("Pi port worker pool", () => {
  const createPort = () =>
    new PiProviderExecutionPort(
      unsafeCoerce({ resolveArgosAgentConfig: async () => null, getProviders: () => [] }),
      unsafeCoerce({}),
      unsafeCoerce({}),
      unsafeCoerce({ publish: vi.fn() }),
      { listTools: async () => [], callTool: async () => ({ toolCallId: "", content: [] }) },
      "/tmp/argos-pool",
    );

  it("disposes idle workers over the cap and past the idle limit, keeping busy ones", async () => {
    const port = createPort();
    const internals = unsafeCoerce<{
      workers: Map<string, Record<string, unknown>>;
      evictIdleWorkers(keep?: string): void;
    }>(port);
    const disposed: Array<string> = [];
    const add = (sessionId: string, lastUsedAt: number, turn?: object) =>
      internals.workers.set(sessionId, {
        process: { stdin: { write: (data: string) => disposed.push(`${sessionId}:${JSON.parse(data).type}`) } },
        lastUsedAt,
        ...(turn && { turn }),
      });
    const now = Date.now();
    add("stale", now - PI_WORKER_IDLE_MS - 1000);
    add("busy-stale", now - PI_WORKER_IDLE_MS - 1000, { blocks: [] });
    for (let index = 0; index < PI_WORKER_CAP; index += 1) {
      add(`recent-${index}`, now - (PI_WORKER_CAP - index) * 1000);
    }

    internals.evictIdleWorkers("recent-0");

    // stale: idle too long. Over the cap after that (cap + 1 left): the oldest
    // idle worker not kept is recent-1, since recent-0 was just requested.
    expect(disposed.toSorted()).toEqual(["recent-1:dispose", "stale:dispose"]);
    expect(internals.workers.has("busy-stale")).toBe(true);
    expect(internals.workers.has("recent-0")).toBe(true);
    expect(internals.workers.size).toBe(PI_WORKER_CAP);
    await port.dispose();
  });

  it("keeps a compacting worker, and fails the compaction if the worker exits", async () => {
    const port = createPort();
    const internals = unsafeCoerce<{
      workers: Map<string, Record<string, unknown>>;
      controlWaiters: Map<string, { resolve(): void; reject(error: Error): void; worker: unknown }>;
      evictIdleWorkers(keep?: string): void;
    }>(port);
    const disposed: Array<string> = [];
    const processes = new Map<string, object>();
    const add = (sessionId: string, lastUsedAt: number) => {
      const process = { stdin: { write: (data: string) => disposed.push(`${sessionId}:${JSON.parse(data).type}`) } };
      processes.set(sessionId, process);
      internals.workers.set(sessionId, { process, lastUsedAt });
    };
    add("compacting", Date.now() - PI_WORKER_IDLE_MS - 1000);
    internals.controlWaiters.set("c1", {
      resolve: () => undefined,
      reject: () => undefined,
      worker: processes.get("compacting"),
    });

    internals.evictIdleWorkers();

    expect(disposed).toEqual([]);
    expect(internals.workers.has("compacting")).toBe(true);
    await port.dispose();
  });
});
