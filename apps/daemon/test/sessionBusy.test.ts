import { describe, expect, it, vi } from "bun:test";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { AcpProviderExecutionPort } from "../src/host/acp-provider-execution";
import { PiProviderExecutionPort } from "../src/host/pi-provider-execution";
import { SessionBusyError, sendOrQueue } from "../src/host/sessionBusy";
import { TurnCoordinator } from "../src/host/turnCoordinator";

type AcpArgs = ConstructorParameters<typeof AcpProviderExecutionPort>;
type PiArgs = ConstructorParameters<typeof PiProviderExecutionPort>;

/** Private state the busy/turn tests seed or inspect directly. */
type AcpInternals = {
  activeTurns: Map<string, unknown>;
  turnStates: Map<string, unknown>;
  pendingPermissions: Map<string, { resolve(response: unknown): void }>;
  handlePermissionRequest(sessionId: string, messageId: string, requestId: string, params: unknown): Promise<unknown>;
};
type PiInternals = { workers: Map<string, unknown> };
type AcpTurnInternals = {
  activeTurns: Map<string, unknown>;
  interruptActiveTurn(sessionId: string): Promise<void>;
  sendMessage(sessionId: string, content: unknown): Promise<unknown>;
  runTurn(
    runtime: unknown,
    sessionId: string,
    agent: { id: string; name: string },
    prompt: unknown,
    controller: AbortController,
    requestId: string,
    assistantMessageId: string,
  ): Promise<void>;
};

// The ports take wide collaborators (config presenter, repository, publisher);
// each test stubs only the members the exercised path touches, so the stubs
// are coerced to the full parameter types here.
const acpPort = (
  sessionRepository: Record<string, unknown>,
  publish = vi.fn(),
  configPresenter: Record<string, unknown> = {},
) =>
  new AcpProviderExecutionPort(
    unsafeCoerce<AcpArgs[0]>(configPresenter),
    unsafeCoerce<AcpArgs[1]>({ getRestricted: async () => false, ...sessionRepository }),
    unsafeCoerce<AcpArgs[2]>({ publish }),
    {
      dataDir: "/tmp",
      appVersion: "1.0.0",
      toolchains: unsafeCoerce<AcpArgs[3]["toolchains"]>({}),
      db: { prepare: vi.fn() },
    },
  );
const acpInternals = (port: AcpProviderExecutionPort) => unsafeCoerce<AcpInternals>(port);

describe("busy sessions", () => {
  it("Pi rejects a send to a busy session without writing message rows", async () => {
    const addMessage = vi.fn(async () => "row");
    const port = new PiProviderExecutionPort(
      unsafeCoerce<PiArgs[0]>({}),
      unsafeCoerce<PiArgs[1]>({ get: vi.fn(async () => ({ id: "session-1" })), addMessage }),
      unsafeCoerce<PiArgs[2]>({}),
      unsafeCoerce<PiArgs[3]>({ publish: vi.fn(), subscribe: vi.fn() }),
      { listTools: async () => [], callTool: async () => ({ content: [] }) },
      "C:/tmp/argos-workspace",
    );
    unsafeCoerce<PiInternals>(port).workers.set("session-1", { turn: { requestId: "r", commandId: "c" } });

    await expect(port.sendMessage("session-1", "hello")).rejects.toBeInstanceOf(SessionBusyError);
    expect(addMessage).not.toHaveBeenCalled();
  });

  it("ACP refuses a restricted session without writing message rows", async () => {
    const addMessage = vi.fn(async () => "row");
    const port = acpPort({
      get: vi.fn(async () => ({ id: "session-1", modelId: "agent" })),
      getRestricted: async () => true,
      addMessage,
    });

    await expect(port.sendMessage("session-1", "hello")).rejects.toThrow("cannot enforce on ACP agents");
    expect(addMessage).not.toHaveBeenCalled();
  });

  it("ACP rejects a send to a busy session without writing message rows", async () => {
    const addMessage = vi.fn(async () => "row");
    const port = acpPort({ get: vi.fn(async () => ({ id: "session-1", modelId: "agent" })), addMessage });
    acpInternals(port).activeTurns.set("session-1", { controller: new AbortController(), eventId: "e", runId: "r" });

    await expect(port.sendMessage("session-1", "hello")).rejects.toBeInstanceOf(SessionBusyError);
    expect(addMessage).not.toHaveBeenCalled();
  });

  it("ACP rejects a concurrent send that races the first one's startup", async () => {
    let releaseAgents!: () => void;
    const agentsGate = new Promise<void>((resolve) => {
      releaseAgents = resolve;
    });
    const addMessage = vi.fn(async () => "row");
    const port = acpPort({ get: vi.fn(async () => ({ id: "session-1", modelId: "agent" })), addMessage }, vi.fn(), {
      getAcpAgents: async () => {
        await agentsGate;
        return [];
      },
    });

    const first = port.sendMessage("session-1", "one");
    await Bun.sleep(0);
    await expect(port.sendMessage("session-1", "two")).rejects.toBeInstanceOf(SessionBusyError);
    releaseAgents();
    // The first send fails on the missing agent, which also clears the reservation.
    await expect(first).rejects.toThrow(/ACP agent not found/);
    await expect(port.sendMessage("session-1", "three")).rejects.toThrow(/ACP agent not found/);
  });
});

describe("sendOrQueue", () => {
  it("queues instead of sending while a turn is active", async () => {
    const sendMessage = vi.fn();
    const queuePendingInput = vi.fn(async () => ({ id: "pending-1" }));
    const input = { text: "hi", provenance: { trust: "untrusted" as const, runKind: "event" as const } };

    const result = await sendOrQueue(
      {
        providerExecutionPort: { sendMessage, getActiveGeneration: () => ({}) },
        sessionRepository: { queuePendingInput },
      },
      "session-1",
      input,
    );

    expect(result).toEqual({ mode: "queued", pendingInputId: "pending-1" });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(queuePendingInput).toHaveBeenCalledWith("session-1", input);
  });

  it("falls back to the queue when the port reports the session busy", async () => {
    const sendMessage = vi.fn(async () => {
      throw new SessionBusyError("session-1");
    });
    const queuePendingInput = vi.fn(async () => ({ id: "pending-2" }));

    const result = await sendOrQueue(
      {
        providerExecutionPort: { sendMessage, getActiveGeneration: () => null },
        sessionRepository: { queuePendingInput },
      },
      "session-1",
      { text: "hi" },
    );

    expect(result).toEqual({ mode: "queued", pendingInputId: "pending-2" });
  });

  it("starts a turn when idle and rethrows unrelated errors", async () => {
    const queuePendingInput = vi.fn();
    const started = await sendOrQueue(
      {
        providerExecutionPort: { sendMessage: async () => ({ requestId: "r", messageId: "m" }) },
        sessionRepository: { queuePendingInput },
      },
      "session-1",
      { text: "hi" },
    );
    expect(started).toEqual({ mode: "started", requestId: "r", messageId: "m" });

    await expect(
      sendOrQueue(
        {
          providerExecutionPort: {
            sendMessage: async () => {
              throw new Error("boom");
            },
          },
          sessionRepository: { queuePendingInput },
        },
        "session-1",
        { text: "hi" },
      ),
    ).rejects.toThrow("boom");
    expect(queuePendingInput).not.toHaveBeenCalled();
  });
});

describe("ACP user-action blocks", () => {
  const permissionRequest = {
    sessionId: "acp-session",
    toolCall: { toolCallId: "tool-1", title: "Read package.json", rawInput: { path: "package.json" } },
    options: [
      { optionId: "allow-once", kind: "allow_once" },
      { optionId: "reject-once", kind: "reject_once" },
    ],
  };

  const startTurn = (port: AcpProviderExecutionPort) => {
    const state = {
      sessionId: "conversation-1",
      requestId: "request-1",
      messageId: "message-1",
      agentName: "Claude Code",
      blocks: [{ type: "content", content: "Streamed so far", status: "loading", timestamp: 1 }],
      lastPersistAt: 0,
      persistTimer: null,
    };
    acpInternals(port).turnStates.set("message-1", state);
    return state;
  };

  it("keeps streamed blocks, names the agent, and persists the pending prompt", async () => {
    const publish = vi.fn();
    const updateAssistantContent = vi.fn(async () => undefined);
    const port = acpPort({ getPermissionMode: vi.fn(async () => "default"), updateAssistantContent }, publish);
    startTurn(port);

    const pending = acpInternals(port).handlePermissionRequest(
      "conversation-1",
      "message-1",
      "request-1",
      permissionRequest,
    );
    await Promise.resolve();
    await Promise.resolve();

    const snapshot = publish.mock.calls.at(-1)?.[1] as { blocks: Array<Record<string, unknown>> };
    expect(snapshot.blocks).toEqual([
      expect.objectContaining({ type: "content", content: "Streamed so far" }),
      expect.objectContaining({
        action_type: "tool_call_permission",
        status: "pending",
        content: "Claude Code requests permission to run Read package.json.",
      }),
    ]);
    expect(updateAssistantContent).toHaveBeenCalledWith(
      "message-1",
      expect.arrayContaining([expect.objectContaining({ action_type: "tool_call_permission", status: "pending" })]),
    );

    await port.respondToolInteraction("conversation-1", "message-1", "tool-1", { kind: "permission", granted: true });
    await expect(pending).resolves.toEqual({ outcome: { outcome: "selected", optionId: "allow-once" } });

    const settled = publish.mock.calls.at(-1)?.[1] as { blocks: Array<Record<string, unknown>> };
    expect(settled.blocks).toHaveLength(2);
    expect(settled.blocks[1]).toEqual(
      expect.objectContaining({ status: "granted", extra: expect.objectContaining({ needsUserAction: false }) }),
    );
  });

  it("reads blocked until every open prompt is answered", async () => {
    const setSessionStatus = vi.fn(async (_sessionId: string, _status: string) => undefined);
    const port = acpPort(
      {
        getPermissionMode: vi.fn(async () => "default"),
        updateAssistantContent: vi.fn(async () => undefined),
        setSessionStatus,
      },
      vi.fn(),
    );
    const { turns } = port as unknown as { turns: TurnCoordinator };
    const handle = turns.begin("conversation-1");
    await turns.markRunning(handle);
    Object.assign(startTurn(port), { handle });
    const ask = (toolCallId: string) =>
      acpInternals(port).handlePermissionRequest("conversation-1", "message-1", "request-1", {
        ...permissionRequest,
        toolCall: { ...permissionRequest.toolCall, toolCallId },
      });
    const answer = (toolCallId: string) =>
      port.respondToolInteraction("conversation-1", "message-1", toolCallId, { kind: "permission", granted: true });

    const prompts = [ask("tool-1"), ask("tool-2")];
    await Bun.sleep(0);
    expect(setSessionStatus.mock.lastCall).toEqual(["conversation-1", "blocked"]);
    await answer("tool-1");
    expect(setSessionStatus.mock.lastCall).toEqual(["conversation-1", "blocked"]);
    await answer("tool-2");
    await Promise.all(prompts);
    expect(setSessionStatus.mock.calls.map((call) => call[1])).toEqual(["generating", "blocked", "generating"]);
  });

  it("marks the prompt denied when the turn is cancelled", async () => {
    const publish = vi.fn();
    const port = acpPort(
      { getPermissionMode: vi.fn(async () => "default"), updateAssistantContent: vi.fn(async () => undefined) },
      publish,
    );
    const state = startTurn(port);

    const pending = acpInternals(port).handlePermissionRequest(
      "conversation-1",
      "message-1",
      "request-1",
      permissionRequest,
    );
    await Promise.resolve();
    await Promise.resolve();
    acpInternals(port)
      .pendingPermissions.get("tool-1")
      ?.resolve({ outcome: { outcome: "cancelled" } });

    await expect(pending).resolves.toEqual({ outcome: { outcome: "cancelled" } });
    expect(state.blocks[1]).toEqual(expect.objectContaining({ status: "denied" }));
  });
});

describe("ACP settle and steer ordering", () => {
  const settleRepository = () => ({
    finalizeAssistantMessage: vi.fn(async () => undefined),
    setMessageError: vi.fn(async () => undefined),
    updateAssistantContent: vi.fn(async () => undefined),
    isActiveSession: vi.fn(async () => false),
    setSessionStatus: vi.fn(async () => undefined),
  });

  it("unregisters the turn before the settle hook drains the queue", async () => {
    const port = acpPort(settleRepository());
    const internals = unsafeCoerce<AcpTurnInternals>(port);
    internals.activeTurns.set("session-1", { controller: new AbortController(), eventId: "m", runId: "request-1" });
    const seen: Array<unknown> = [];
    port.setTurnSettledHandler((sessionId) => {
      seen.push(port.getActiveGeneration(sessionId));
    });
    const runtime = {
      async *runPromptTurn() {
        yield {
          sessionId: "acp",
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } },
        };
      },
    };

    await internals.runTurn(
      runtime,
      "session-1",
      { id: "agent", name: "Agent" },
      { text: "hello" },
      new AbortController(),
      "request-1",
      "m",
    );

    expect(seen).toEqual([null]);
  });

  const steerSetup = () => {
    const setSessionStatus = vi.fn(async () => undefined);
    const coordinator = new TurnCoordinator({
      sessionRepository: { setSessionStatus },
      eventPublisher: { publish: vi.fn() },
    });
    const drained = vi.fn();
    coordinator.setSettledHandler(drained);
    const port = new AcpProviderExecutionPort(
      unsafeCoerce<AcpArgs[0]>({}),
      unsafeCoerce<AcpArgs[1]>({}),
      unsafeCoerce<AcpArgs[2]>({ publish: vi.fn() }),
      {
        dataDir: "/tmp",
        appVersion: "1.0.0",
        toolchains: unsafeCoerce<AcpArgs[3]["toolchains"]>({}),
        db: { prepare: vi.fn() },
      },
      undefined,
      coordinator,
    );
    const internals = unsafeCoerce<AcpTurnInternals>(port);
    // The steer turn: reserve it the way the real sendMessage does.
    const sendMessage = vi.fn(async (sessionId: string) => coordinator.markRunning(coordinator.begin(sessionId)));
    internals.sendMessage = sendMessage;
    return { coordinator, drained, port, internals, sendMessage, setSessionStatus };
  };

  it("suppresses the interrupted turn's drain so steer input runs next", async () => {
    const { coordinator, drained, port, internals, sendMessage } = steerSetup();
    const old = coordinator.begin("session-1");
    await coordinator.markRunning(old);
    internals.activeTurns.set("session-1", { controller: new AbortController(), eventId: "m", runId: "request-1" });
    internals.interruptActiveTurn = async (sessionId) => {
      internals.activeTurns.delete(sessionId);
      await coordinator.settle(old, { ok: true });
    };

    await port.steerActiveTurn("session-1", "change course");

    expect(drained).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith("session-1", "change course");
  });

  it("ignores the interrupted turn's late settle once steer detached it", async () => {
    const { coordinator, drained, port, internals, setSessionStatus } = steerSetup();
    const old = coordinator.begin("session-1");
    await coordinator.markRunning(old);
    internals.activeTurns.set("session-1", { controller: new AbortController(), eventId: "m", runId: "request-1" });
    // The interrupted turn does not settle within the steer's wait.
    internals.interruptActiveTurn = async () => undefined;

    await port.steerActiveTurn("session-1", "change course");
    const steerTurn = coordinator.current("session-1");
    setSessionStatus.mockClear();
    await coordinator.settle(old, { ok: true });

    expect(setSessionStatus).not.toHaveBeenCalled();
    expect(drained).not.toHaveBeenCalled();
    expect(steerTurn && coordinator.isCurrent(steerTurn)).toBe(true);
    expect(coordinator.state("session-1")).toBe("running");
  });
});

describe("ACP turn release backstop", () => {
  it("frees the session when persisting a failed turn throws", async () => {
    const coordinator = new TurnCoordinator({
      sessionRepository: { setSessionStatus: vi.fn(async () => undefined) },
      eventPublisher: { publish: vi.fn() },
    });
    const port = new AcpProviderExecutionPort(
      unsafeCoerce<AcpArgs[0]>({}),
      unsafeCoerce<AcpArgs[1]>({
        setMessageError: async () => {
          throw new Error("database is locked");
        },
      }),
      unsafeCoerce<AcpArgs[2]>({ publish: vi.fn() }),
      {
        dataDir: "/tmp",
        appVersion: "1.0.0",
        toolchains: unsafeCoerce<AcpArgs[3]["toolchains"]>({}),
        db: { prepare: vi.fn() },
      },
      undefined,
      coordinator,
    );
    const runtime = {
      // oxlint-disable-next-line require-yield -- the agent fails before streaming anything
      async *runPromptTurn() {
        throw new Error("agent crashed");
      },
    };

    await expect(
      unsafeCoerce<AcpTurnInternals>(port).runTurn(
        runtime,
        "session-1",
        { id: "agent", name: "Agent" },
        { text: "hello" },
        new AbortController(),
        "request-1",
        "m",
      ),
    ).rejects.toThrow("database is locked");
    expect(coordinator.isBusy("session-1")).toBe(false);
  });
});

describe("sendOrQueue starting turns", () => {
  it("queues while a turn is still starting, before getActiveGeneration sees it", async () => {
    const sendMessage = vi.fn();
    const queuePendingInput = vi.fn(async () => ({ id: "p" }));
    const result = await sendOrQueue(
      {
        providerExecutionPort: { sendMessage, getActiveGeneration: () => null, isTurnBusy: () => true },
        sessionRepository: { queuePendingInput },
      },
      "session-1",
      { text: "hi" },
    );
    expect(result).toEqual({ mode: "queued", pendingInputId: "p" });
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe("sendOrQueue drain kick", () => {
  it("re-runs the drain after queuing so a just-settled session does not strand the item", async () => {
    const resumePendingQueue = vi.fn(async () => undefined);
    await sendOrQueue(
      {
        providerExecutionPort: { sendMessage: vi.fn(), getActiveGeneration: () => ({}) },
        sessionRepository: { queuePendingInput: async () => ({ id: "p" }), resumePendingQueue },
      },
      "session-1",
      { text: "hi" },
    );
    expect(resumePendingQueue).toHaveBeenCalledWith("session-1");
  });
});
