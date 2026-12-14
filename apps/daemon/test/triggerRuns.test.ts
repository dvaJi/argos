import { afterEach, describe, expect, it, vi } from "bun:test";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { TriggerRecord, TriggerUpsertInput } from "@argos/shared/triggers";
import type { SendMessageInput } from "@argos/shared/types/agent-interface";
import { DaemonTriggerRuntime } from "../src/host/daemonTriggerRuntime";
import type { SessionWaitOptions, SessionWaitOutcome } from "../src/host/orchestrationWait";
import { waitForSession } from "../src/host/orchestrationWait";
import { AFTER_FAILURE_MS, MAX_QUEUED_RUNS } from "../src/host/triggerRuns";
import { describeEvent } from "../src/host/triggers/util";

interface Turn {
  end(outcome: SessionWaitOutcome): void;
  needsUser(value: boolean): void;
}

const runtimes: Array<DaemonTriggerRuntime> = [];
afterEach(() => {
  for (const runtime of runtimes.splice(0)) {
    runtime.stop();
  }
});

/** A runtime whose turns end only when the test says so. `db` carries state over a simulated restart. */
function setup(db = new Database(":memory:"), options: { busy?: boolean } = {}) {
  const turns = new Map<string, Turn>();
  let sessions = 0;
  const create = vi.fn(async (input: { restricted?: boolean; agentId: string }) => {
    void input;
    sessions += 1;
    return { id: `session-${sessions}` };
  });
  const sendMessage = vi.fn(async (sessionId: string, input: SendMessageInput | string) => {
    void sessionId;
    void input;
    return { requestId: "r", messageId: "m" };
  });
  const cancelGeneration = vi.fn(async (sessionId: string) => {
    // A stopped Pi turn ends as a success.
    turns.get(sessionId)?.end("done");
  });
  const deletePendingInput = vi.fn(async () => undefined);
  const runtime = new DaemonTriggerRuntime({
    db,
    eventPublisher: { publish: vi.fn() },
    sessionRepository: {
      create,
      get: async () => ({ providerId: "openai" }),
      queuePendingInput: async () => ({ id: "pending-1" }),
      deletePendingInput,
    },
    providerExecutionPort: {
      sendMessage,
      getActiveGeneration: () => (options.busy ? { eventId: "e", runId: "r" } : null),
      cancelGeneration,
    },
    resolveAgentModel: async () => ({ providerId: "openai", modelId: "model-1" }),
    workspace: { registerWorkspace: async () => undefined, createGitWorktree: async () => ({ worktreePath: "/w" }) },
    waitForTurn: (sessionId: string, wait: SessionWaitOptions) =>
      new Promise((resolve) => {
        turns.set(sessionId, { end: resolve, needsUser: (value) => wait.onNeedsUser?.(value) });
        wait.signal?.addEventListener("abort", () => resolve("aborted"), { once: true });
      }),
    dataDir: path.join(tmpdir(), `argos-trigger-runs-${randomUUID()}`),
  });
  runtimes.push(runtime);
  const add = (input: Partial<TriggerUpsertInput> = {}) =>
    runtime.upsert({
      name: "GitHub",
      type: "webhook",
      config: {},
      prompt: "Fix {{payload.body.n}}",
      agentId: "argos",
      ...input,
    });
  const fire = async (trigger: TriggerRecord, n: number) => {
    const response = await runtime.handleWebhook(
      trigger.id,
      new Request("http://localhost/hook", {
        method: "POST",
        headers: { Authorization: `Bearer ${trigger.secret}`, "x-github-delivery": `d-${n}` },
        body: JSON.stringify({ n, issue: { number: n, title: `Issue ${n}` } }),
      }),
    );
    await settle();
    return response.status;
  };
  const statuses = () => runtime.listRuns().runs.map((run) => `${run.label}:${run.status}`);
  const sent = () => sendMessage.mock.calls.map(([, input]) => (typeof input === "string" ? input : input.text));
  return { runtime, db, turns, create, sendMessage, cancelGeneration, deletePendingInput, add, fire, statuses, sent };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const settleFailure = () => new Promise((resolve) => setTimeout(resolve, AFTER_FAILURE_MS + 50));

describe("trigger run queue", () => {
  it("starts up to the limit and runs waiting events in order as places free up", async () => {
    const t = setup();
    const trigger = t.add({ maxConcurrent: 2 });
    for (const n of [1, 2, 3, 4, 5]) {
      expect(await t.fire(trigger, n)).toBe(202);
    }
    expect(t.create).toHaveBeenCalledTimes(2);
    expect(t.statuses()).toEqual([
      "#1 Issue 1:running",
      "#2 Issue 2:running",
      "#3 Issue 3:queued",
      "#4 Issue 4:queued",
      "#5 Issue 5:queued",
    ]);

    t.turns.get("session-1")!.end("done");
    await settle();
    expect(t.sent()).toEqual(["Fix 1", "Fix 2", "Fix 3"]);

    t.turns.get("session-2")!.end("error");
    await settleFailure();
    expect(t.sent()).toHaveLength(4);
    expect(t.runtime.listRuns().counts).toEqual({ running: 2, waiting: 0, queued: 1, failed: 1 });
    expect(t.runtime.listRuns({ failedOnly: true }).runs.map((run) => run.status)).toEqual([
      "running",
      "running",
      "queued",
      "failed",
    ]);
  });

  it("starts every event at once without a limit, as before", async () => {
    const t = setup();
    const trigger = t.add();
    expect(trigger.maxConcurrent).toBeNull();
    for (const n of [1, 2, 3, 4]) {
      await t.fire(trigger, n);
    }
    expect(t.create).toHaveBeenCalledTimes(4);
  });

  it("frees the place when a run cannot start", async () => {
    const t = setup();
    const trigger = t.add({ maxConcurrent: 1 });
    t.create.mockRejectedValueOnce(new Error("No model"));
    await t.fire(trigger, 1);
    await t.fire(trigger, 2);
    await settleFailure();
    expect(t.statuses()).toEqual(["#2 Issue 2:running", "#1 Issue 1:failed"]);
    expect(t.runtime.listRuns().runs[1].error).toBe("No model");
  });

  it("keeps the place through a timeout and while the agent waits for an answer", async () => {
    const t = setup();
    const trigger = t.add({ maxConcurrent: 1 });
    await t.fire(trigger, 1);
    await t.fire(trigger, 2);
    const first = t.turns.get("session-1")!;
    first.needsUser(true);
    expect(t.runtime.listRuns().counts).toMatchObject({ waiting: 1, running: 0, queued: 1 });
    first.needsUser(false);
    expect(t.runtime.listRuns().counts).toMatchObject({ waiting: 0, running: 1, queued: 1 });
    first.end("timeout");
    await settle();
    expect(t.create).toHaveBeenCalledTimes(1);
    expect(t.statuses()).toEqual(["#1 Issue 1:running", "#2 Issue 2:queued"]);
    t.turns.get("session-1")!.end("done");
    await settle();
    expect(t.create).toHaveBeenCalledTimes(2);
  });

  it("runs a waiting event with the trust it arrived under", async () => {
    const t = setup();
    const trigger = t.add({ maxConcurrent: 1, trust: "outside" });
    await t.fire(trigger, 1);
    await t.fire(trigger, 2);
    t.add({ id: trigger.id, trust: "owner", agentId: "other" });
    t.turns.get("session-1")!.end("done");
    await settle();
    expect(t.create.mock.calls[1][0]).toMatchObject({ restricted: true, agentId: "argos" });
    expect(t.sendMessage.mock.calls[1][1]).toMatchObject({ provenance: { trust: "untrusted" } });
  });

  it("applies a changed limit to saved triggers, and keeps it when an update leaves it out", async () => {
    const t = setup();
    const trigger = t.add({ maxConcurrent: 1 });
    for (const n of [1, 2, 3]) {
      await t.fire(trigger, n);
    }
    expect(t.add({ id: trigger.id }).maxConcurrent).toBe(1);
    expect(t.create).toHaveBeenCalledTimes(1);
    t.add({ id: trigger.id, maxConcurrent: null });
    await settle();
    expect(t.create).toHaveBeenCalledTimes(3);
  });

  it("does not restart the source when only the limit changes", async () => {
    const t = setup();
    const input = {
      name: "Log",
      type: "command" as const,
      config: { command: `"${process.execPath}" -e "console.log('line'); setTimeout(() => {}, 20000)"`, follow: true },
      prompt: "Line",
      trust: "owner" as const,
    };
    const trigger = t.add(input);
    t.runtime.start();
    await Bun.sleep(600);
    expect(t.runtime.listRuns().runs).toHaveLength(1);
    expect(t.add({ ...input, id: trigger.id, maxConcurrent: 2 }).maxConcurrent).toBe(2);
    await Bun.sleep(600);
    expect(t.runtime.listRuns().runs).toHaveLength(1);
    t.add({ ...input, id: trigger.id, prompt: "Changed" });
    await Bun.sleep(600);
    expect(t.runtime.listRuns().runs).toHaveLength(2);
  });

  it("starts nothing while the trigger is off and continues when it is back on", async () => {
    const t = setup();
    const trigger = t.add({ maxConcurrent: 1 });
    await t.fire(trigger, 1);
    await t.fire(trigger, 2);
    t.runtime.toggle(trigger.id, false);
    t.turns.get("session-1")!.end("done");
    await settle();
    expect(t.statuses()).toEqual(["#2 Issue 2:queued", "#1 Issue 1:done"]);
    t.runtime.toggle(trigger.id, true);
    await settle();
    expect(t.create).toHaveBeenCalledTimes(2);
  });

  it("refuses events once the queue is full, and takes a retry of one later", async () => {
    const t = setup();
    const trigger = t.add({ maxConcurrent: 1 });
    await t.fire(trigger, 0);
    const insert = t.db.prepare(
      `INSERT INTO argos_trigger_runs (id, trigger_id, trigger_name, trigger_type, status, label, text, target_json, queued_at)
       VALUES (?, ?, 'x', 'webhook', 'queued', 'filler', 'x', '{}', 1)`,
    );
    for (let n = 0; n < MAX_QUEUED_RUNS; n += 1) {
      insert.run(`filler-${n}`, trigger.id);
    }
    expect(await t.fire(trigger, 7)).toBe(503);
    expect(t.runtime.list()[0].lastError).toContain("queue is full");
    expect(t.runtime.clearQueue(trigger.id)).toBe(MAX_QUEUED_RUNS);
    expect(await t.fire(trigger, 7)).toBe(202);
    expect(t.statuses()).toContain("#7 Issue 7:queued");
  });

  it("stops an active run, keeps it stopped, and starts the next", async () => {
    const t = setup();
    const trigger = t.add({ maxConcurrent: 1 });
    await t.fire(trigger, 1);
    await t.fire(trigger, 2);
    await t.fire(trigger, 3);
    const [active, , last] = t.runtime.listRuns().runs;
    expect(await t.runtime.cancelRun(last.id)).toBe(true);
    expect(t.cancelGeneration).not.toHaveBeenCalled();
    expect(await t.runtime.cancelRun(active.id)).toBe(true);
    await settle();
    expect(t.cancelGeneration).toHaveBeenCalledWith("session-1");
    expect(t.statuses()[0]).toBe("#2 Issue 2:running");
    expect(t.statuses().slice(1).sort()).toEqual(["#1 Issue 1:cancelled", "#3 Issue 3:cancelled"]);
    expect(await t.runtime.cancelRun(active.id)).toBe(false);
  });

  it("does not send the prompt of a run stopped while it was starting", async () => {
    const t = setup();
    const trigger = t.add({ maxConcurrent: 1 });
    let created = (value: { id: string }) => void value;
    t.create.mockReturnValueOnce(new Promise((resolve) => (created = resolve)));
    await t.fire(trigger, 1);
    const [run] = t.runtime.listRuns().runs;
    expect(run.status).toBe("starting");
    await t.runtime.cancelRun(run.id);
    created({ id: "late" });
    await settle();
    expect(t.sendMessage).not.toHaveBeenCalled();
    expect(t.statuses()).toEqual(["#1 Issue 1:cancelled"]);
  });

  it("runs a bound chat one event at a time and never stops someone else's turn in it", async () => {
    const t = setup(undefined, { busy: true });
    const trigger = t.add({ sessionId: "mine", trust: "owner", maxConcurrent: 5 });
    await t.fire(trigger, 1);
    await t.fire(trigger, 2);
    expect(t.statuses()).toEqual(["#1 Issue 1:running", "#2 Issue 2:queued"]);
    await t.runtime.cancelRun(t.runtime.listRuns().runs[0].id);
    expect(t.deletePendingInput).toHaveBeenCalledWith("mine", "pending-1");
    expect(t.cancelGeneration).not.toHaveBeenCalled();
  });

  it("picks the queue up after a restart", async () => {
    const before = setup();
    const trigger = before.add({ maxConcurrent: 1 });
    await before.fire(trigger, 1);
    await before.fire(trigger, 2);
    before.runtime.stop();
    await settle();

    const after = setup(before.db);
    after.runtime.start({ holdRuns: true });
    await after.fire(trigger, 3);
    expect(after.statuses()).toEqual(["#1 Issue 1:running", "#2 Issue 2:queued", "#3 Issue 3:queued"]);
    after.runtime.resumeRuns();
    await settle();
    // The earlier run is followed, not sent again, and still holds the only place.
    expect(after.sendMessage).not.toHaveBeenCalled();
    after.turns.get("session-1")!.end("error");
    await settleFailure();
    expect(after.sent()).toEqual(["Fix 2"]);
    expect(after.runtime.listRuns().runs.at(-1)).toMatchObject({
      status: "failed",
      error: "Argos restarted during this run.",
    });
  });

  it("keeps the queue when the agents die just before the daemon", async () => {
    const t = setup();
    const trigger = t.add({ maxConcurrent: 1 });
    await t.fire(trigger, 1);
    await t.fire(trigger, 2);
    t.turns.get("session-1")!.end("error");
    await settle();
    t.runtime.stop();
    await settleFailure();
    // Left active, so the next start can say the restart ended it.
    expect(t.statuses()).toEqual(["#1 Issue 1:running", "#2 Issue 2:queued"]);
    expect(t.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("queues a run again when the restart came before it had a chat", async () => {
    const before = setup();
    const trigger = before.add({ maxConcurrent: 1 });
    before.create.mockReturnValueOnce(new Promise(() => undefined));
    await before.fire(trigger, 1);
    before.runtime.stop();

    const after = setup(before.db);
    after.runtime.start();
    await settle();
    expect(after.sent()).toEqual(["Fix 1"]);
  });

  it("erases the prompt of finished runs and forgets a deleted trigger", async () => {
    const t = setup();
    const trigger = t.add({ maxConcurrent: 1 });
    await t.fire(trigger, 1);
    t.turns.get("session-1")!.end("done");
    await settle();
    expect(t.db.prepare("SELECT text FROM argos_trigger_runs").all()).toEqual([{ text: "" }]);
    t.runtime.remove(trigger.id);
    expect(t.runtime.listRuns().runs).toEqual([]);
  });
});

it("waits through a prompt when asked to report it", async () => {
  let needsUserAction = true;
  let busy = true;
  let notify = () => {};
  const reports: Array<boolean> = [];
  const wait = waitForSession(
    {
      subscribe: (_name, handler) => {
        notify = () => handler({ sessionId: "s" });
        return () => undefined;
      },
      isBusy: () => busy,
      getGenerationStatus: () => (busy ? "generating" : "done"),
      pendingInputCount: () => 0,
      lastAssistant: () => ({ text: null, needsUserAction }),
    },
    "s",
    { onNeedsUser: (value) => reports.push(value) },
  );
  needsUserAction = false;
  notify();
  await settle();
  busy = false;
  notify();
  expect((await wait).outcome).toBe("done");
  expect(reports).toEqual([true, false]);
});

it("describes events in one line", () => {
  const describeBody = (body: unknown) => describeEvent({ type: "received", payload: { body, headers: {} } });
  expect(describeBody({ action: "labeled", issue: { number: 12, title: "Crash\n on start" } })).toBe(
    "#12 Crash on start (labeled)",
  );
  expect(describeBody({ pull_request: { number: 3, title: "Fix" } })).toBe("#3 Fix");
  expect(describeBody({ message: "x".repeat(500) })).toHaveLength(160);
  expect(describeBody(null)).toBe("received");
  expect(describeEvent({ type: "file", payload: { names: ["a.pdf", "b.pdf"] } })).toBe("a.pdf, b.pdf");
});
