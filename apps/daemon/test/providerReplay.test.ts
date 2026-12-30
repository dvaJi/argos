import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { BunSessionRepository } from "../src/host/bun-session-repository";
import { summarizeAssistantBlocks, waitForSession } from "../src/host/orchestrationWait";
import { PiProviderExecutionPort } from "../src/host/pi-provider-execution";
import { TurnCoordinator } from "../src/host/turnCoordinator";

/**
 * Replay tests (orchestrator phase 6, docs/issues/provider-replay-tests): scripted
 * Pi worker event streams (test/fixtures/replay) run through the real Pi port,
 * turn coordinator and session repository. Only the worker process is faked.
 */

type Script = Array<Record<string, unknown>>;
type Published = { event: string; payload: Record<string, unknown> };

const loadScript = async (name: string): Promise<Script> =>
  (await Bun.file(new URL(`./fixtures/replay/${name}.ndjson`, import.meta.url)).text())
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Record<string, unknown>);

/** Lets every pending microtask and timer-0 callback run. */
const flush = async () => {
  for (let index = 0; index < 5; index += 1) {
    await Bun.sleep(0);
  }
};

const createHarness = (scripts: Array<Script>) => {
  const db = new Database(":memory:");
  const repo = new BunSessionRepository(unsafeCoerce<ConstructorParameters<typeof BunSessionRepository>[0]>(db));
  const published: Array<Published> = [];
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  const publisher = {
    publish: (event: string, payload: unknown) => {
      published.push({ event, payload: payload as Record<string, unknown> });
      for (const handler of handlers.get(event) ?? []) {
        handler(payload);
      }
    },
    subscribe: (event: string, handler: (payload: unknown) => void) => {
      const set = handlers.get(event) ?? new Set();
      set.add(handler);
      handlers.set(event, set);
      return () => set.delete(handler);
    },
  };
  const coordinator = new TurnCoordinator({ sessionRepository: repo, eventPublisher: publisher });
  const port = new PiProviderExecutionPort(
    unsafeCoerce({
      resolveArgosAgentConfig: async () => null,
      getProviders: () => [],
    }),
    repo,
    unsafeCoerce({}),
    unsafeCoerce(publisher),
    { listTools: async () => [], callTool: async () => ({ toolCallId: "", content: [] }) },
    "/tmp/argos-replay",
    undefined,
    coordinator,
  );

  // The fake worker: each prompt plays the next script; `__pause` lines wait for `resume()`.
  const toWorker: Array<Record<string, unknown>> = [];
  let resumePaused: (() => void) | null = null;
  const playing = new Set<Promise<void>>();
  const internals = unsafeCoerce<{
    workers: Map<string, unknown>;
    getWorker(sessionId: string): Promise<unknown>;
    onEvent(sessionId: string, worker: unknown, event: unknown, ready: () => void, fail: () => void): Promise<void>;
  }>(port);
  const play = async (sessionId: string, worker: unknown, script: Script, requestId: string) => {
    for (const line of script) {
      if (line.type === "__pause") {
        await new Promise<void>((resolve) => {
          resumePaused = resolve;
        });
        continue;
      }
      const event = JSON.parse(JSON.stringify(line).replaceAll("$REQUEST", requestId)) as Record<string, unknown>;
      await internals.onEvent(
        sessionId,
        worker,
        event,
        () => undefined,
        () => undefined,
      );
      await Bun.sleep(0);
    }
  };
  internals.getWorker = async (sessionId: string) => {
    const existing = internals.workers.get(sessionId);
    if (existing) {
      return existing;
    }
    const worker: Record<string, unknown> = {
      signature: "replay",
      ready: Promise.resolve(),
      cwd: "/tmp/argos-replay",
      planMode: false,
      restricted: false,
    };
    worker.process = {
      stdin: {
        write: (data: string) => {
          const message = JSON.parse(data) as Record<string, unknown>;
          toWorker.push(message);
          if (message.type === "prompt") {
            const script = scripts.shift();
            if (!script) {
              throw new Error("No replay script left for this prompt");
            }
            const run = play(sessionId, worker, script, String(message.id));
            playing.add(run);
            void run.finally(() => playing.delete(run));
          }
          if (message.type === "abort") {
            // A real worker ends an aborted run with `settled`.
            queueMicrotask(() => {
              resumePaused?.();
              resumePaused = null;
            });
          }
        },
      },
      kill: () => true,
    };
    internals.workers.set(sessionId, worker);
    return worker;
  };

  repo.setPendingQueueSender((sessionId, input) => port.sendMessage(sessionId, input));
  coordinator.setSettledHandler((sessionId) => {
    void repo.resumePendingQueue(sessionId);
  });

  const seed = (sessionId: string) =>
    db.run(
      `INSERT INTO daemon_sessions (id, agent_id, title, status, generation_status, provider_id, model_id, created_at, updated_at)
       VALUES (?, 'agent', 'Replay', 'idle', 'idle', 'openai', 'gpt', 1, 1)`,
      [sessionId],
    );
  const messages = async (sessionId: string) =>
    (await repo.listMessages(sessionId)).map((message) => ({
      role: message.role,
      status: message.status,
      blocks: message.role === "assistant" ? (JSON.parse(message.content) as Array<Record<string, unknown>>) : null,
      text: message.role === "user" ? (JSON.parse(message.content) as { text: string }).text : null,
    }));
  const statuses = (sessionId: string) =>
    published
      .filter((item) => item.event === "sessions.status.changed" && item.payload.sessionId === sessionId)
      .map((item) => item.payload.status);
  const resume = () => {
    const resolve = resumePaused;
    resumePaused = null;
    resolve?.();
  };
  /** Waits until no script is playing (a paused one counts as idle) and settles finished. */
  const idle = async () => {
    for (let round = 0; round < 50; round += 1) {
      await flush();
      const running = [...playing];
      if (resumePaused || running.length === 0) {
        await flush();
        return;
      }
      await Promise.race([Promise.all(running), Bun.sleep(5)]);
    }
    throw new Error("replay did not go idle");
  };
  return { db, repo, port, coordinator, published, publisher, toWorker, seed, messages, statuses, resume, idle };
};

const contentOf = (blocks: Array<Record<string, unknown>> | null) =>
  (blocks ?? [])
    .filter((block) => block.type === "content")
    .map((block) => block.content)
    .join("");

describe("Pi replay", () => {
  it("persists a streamed text turn and publishes its lifecycle in order", async () => {
    const harness = createHarness([await loadScript("pi-text-turn")]);
    harness.seed("s1");

    await harness.port.sendMessage("s1", { text: "Say hello" });
    await harness.idle();

    const [user, assistant] = await harness.messages("s1");
    expect(user?.text).toBe("Say hello");
    expect(contentOf(assistant?.blocks ?? null)).toBe("Hello world");
    expect(assistant?.blocks?.map((block) => [block.type, block.status])).toEqual([
      ["reasoning_content", "success"],
      ["content", "success"],
    ]);
    expect(harness.statuses("s1")).toEqual(["generating", "done"]);
    const lifecycle = harness.published.map((item) => item.event).filter((event) => event.startsWith("chat.stream."));
    expect(lifecycle.at(-1)).toBe("chat.stream.completed");
    expect(lifecycle.filter((event) => event === "chat.stream.updated").length).toBeGreaterThan(0);
    expect(harness.coordinator.isBusy("s1")).toBe(false);
  });

  it("records tool calls with their streamed output", async () => {
    const harness = createHarness([await loadScript("pi-tool-turn")]);
    harness.seed("s1");

    await harness.port.sendMessage("s1", { text: "List files" });
    await harness.idle();

    const [, assistant] = await harness.messages("s1");
    const tool = assistant?.blocks?.find((block) => block.type === "tool_call");
    expect(tool).toEqual(
      expect.objectContaining({
        status: "success",
        tool_call: expect.objectContaining({ name: "bash", response: "a.txt" }),
      }),
    );
    expect(contentOf(assistant?.blocks ?? null)).toBe("Found a.txt.");
  });

  it("fails a turn whose model call failed, though Pi settles it normally", async () => {
    const harness = createHarness([
      [
        { type: "accepted", id: "$REQUEST" },
        { type: "settled", sessionFile: "/tmp/pi.jsonl", error: "401 bad key" },
      ],
      await loadScript("pi-text-turn"),
    ]);
    harness.seed("s1");

    await harness.port.sendMessage("s1", { text: "Try" });
    await harness.repo.queuePendingInput("s1", { text: "Next" });
    await harness.idle();

    const [, assistant] = await harness.messages("s1");
    expect(assistant?.status).toBe("error");
    expect(JSON.stringify(assistant?.blocks)).toContain("401 bad key");
    expect(harness.statuses("s1")).toEqual(["generating", "error"]);
    expect(await harness.repo.listPendingInputs("s1")).toHaveLength(1);
    expect(harness.coordinator.isBusy("s1")).toBe(false);
  });

  it("keeps the partial reply of a failed turn and does not drain the queue", async () => {
    const harness = createHarness([await loadScript("pi-failing-turn"), await loadScript("pi-text-turn")]);
    harness.seed("s1");

    await harness.port.sendMessage("s1", { text: "Try" });
    await harness.repo.queuePendingInput("s1", { text: "Next" });
    await harness.idle();

    const rows = await harness.messages("s1");
    expect(rows).toHaveLength(2);
    expect(rows[1]?.status).toBe("error");
    expect(harness.statuses("s1").at(-1)).toBe("error");
    expect(await harness.repo.listPendingInputs("s1")).toHaveLength(1);
  });

  it("drains a message queued mid-turn into the next turn", async () => {
    const harness = createHarness([await loadScript("pi-paused-turn"), await loadScript("pi-text-turn")]);
    harness.seed("s1");

    await harness.port.sendMessage("s1", { text: "First" });
    await harness.idle();
    await harness.repo.queuePendingInput("s1", { text: "Second" });
    harness.resume();
    await harness.idle();

    const rows = await harness.messages("s1");
    expect(rows.map((row) => row.text ?? contentOf(row.blocks))).toEqual([
      "First",
      "Working done",
      "Second",
      "Hello world",
    ]);
    expect(await harness.repo.listPendingInputs("s1")).toHaveLength(0);
    expect(harness.statuses("s1")).toEqual(["generating", "done", "generating", "done"]);
  });

  it("does not drain after STOP, and ignores events that arrive after the turn ended", async () => {
    const harness = createHarness([await loadScript("pi-paused-turn")]);
    harness.seed("s1");

    await harness.port.sendMessage("s1", { text: "Long job" });
    await harness.idle();
    await harness.repo.queuePendingInput("s1", { text: "Queued" });
    await harness.port.cancelGeneration("s1");
    await harness.idle();

    expect(harness.toWorker.map((message) => message.type)).toEqual(["prompt", "abort"]);
    expect(await harness.repo.listPendingInputs("s1")).toHaveLength(1);
    const before = await harness.messages("s1");

    // A late delta from the stopped run must not touch the saved reply.
    const internals = unsafeCoerce<{
      workers: Map<string, unknown>;
      onEvent(sessionId: string, worker: unknown, event: unknown, ready: () => void, fail: () => void): Promise<void>;
    }>(harness.port);
    await internals.onEvent(
      "s1",
      internals.workers.get("s1"),
      { type: "delta", kind: "text", text: " late" },
      () => undefined,
      () => undefined,
    );
    await harness.idle();
    expect(await harness.messages("s1")).toEqual(before);
  });

  it("surfaces a permission prompt to a waiting orchestrator, then finishes after the answer", async () => {
    const harness = createHarness([await loadScript("pi-permission-turn")]);
    harness.seed("s1");
    const waitDeps = {
      subscribe: harness.publisher.subscribe,
      isBusy: (sessionId: string) => harness.coordinator.isBusy(sessionId),
      getGenerationStatus: (sessionId: string) =>
        (
          harness.db.prepare("SELECT generation_status AS status FROM daemon_sessions WHERE id = ?").get(sessionId) as
            | { status: string }
            | undefined
        )?.status ?? null,
      pendingInputCount: () => 0,
      // Reads the saved message, like the real wait: the prompt must be persisted.
      lastAssistant: (sessionId: string) => {
        const row = harness.db
          .prepare(
            "SELECT content FROM daemon_messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at DESC, rowid DESC LIMIT 1",
          )
          .get(sessionId) as { content: string } | undefined;
        return row ? summarizeAssistantBlocks(row.content) : null;
      },
    };

    await harness.port.sendMessage("s1", { text: "Clean up" });
    const waiting = waitForSession(waitDeps, "s1", { timeoutMs: 60_000 });
    await harness.idle();
    expect((await waiting).outcome).toBe("needs_user_action");

    const [, assistant] = await harness.messages("s1");
    expect(assistant?.blocks?.some((block) => block.type === "action")).toBe(true);
    expect(harness.statuses("s1")).toEqual(["generating", "blocked"]);

    const result = await harness.port.respondToolInteraction("s1", "unused", "perm-1", {
      kind: "permission",
      granted: true,
    });
    expect(result).toEqual(expect.objectContaining({ handledInline: true }));
    expect(harness.toWorker.at(-1)).toEqual(expect.objectContaining({ type: "permissionResponse", granted: true }));

    const done = waitForSession(waitDeps, "s1", { timeoutMs: 60_000 });
    harness.resume();
    await harness.idle();
    expect((await done).outcome).toBe("done");
    expect(harness.statuses("s1")).toEqual(["generating", "blocked", "generating", "done"]);
  });
});
