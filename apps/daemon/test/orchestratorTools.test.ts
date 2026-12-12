import { Database } from "bun:sqlite";
import { describe, expect, it, vi } from "bun:test";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { ArgosOrchestrationRuntime, MAX_DELEGATION_DEPTH } from "../src/host/argosOrchestrationRuntime";
import { BunSessionRepository } from "../src/host/bun-session-repository";
import { COMMAND_RECEIPTS_DDL, CommandReceiptStore } from "../src/host/commandReceipts";
import { createOrchestrationSessionActions } from "../src/host/orchestrationSessionActions";
import { summarizeAssistantBlocks, waitForSession, type SessionWaitDeps } from "../src/host/orchestrationWait";

/** Orchestrator tools (docs/issues/orchestrator-tools). */

type Runtime = ArgosOrchestrationRuntime;
type ToolResult = { toolResult: unknown };

const call = async (runtime: Runtime, name: string, args: Record<string, unknown>, caller?: string) =>
  unsafeCoerce<ToolResult>(
    await runtime.call({
      id: "call-1",
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
      ...(caller && { conversationId: caller }),
    }),
  ).toolResult as Record<string, unknown>;

const setup = () => {
  const db = new Database(":memory:");
  const repo = new BunSessionRepository(unsafeCoerce<ConstructorParameters<typeof BunSessionRepository>[0]>(db));
  const runtime = new ArgosOrchestrationRuntime(db, async () => []);
  const seed = (id: string, agentId = "worker", generationStatus = "idle") =>
    db.run(
      `INSERT INTO daemon_sessions (id, agent_id, title, status, generation_status, created_at, updated_at)
       VALUES (?, ?, 'T', 'idle', ?, ?, ?)`,
      [id, agentId, generationStatus, Date.now(), Date.now()],
    );
  let created = 0;
  const actions = {
    send: vi.fn(async (_sessionId: string, input: { mode: string }) => ({
      mode: input.mode === "queue" ? "queued" : "started",
    })),
    steer: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    create: vi.fn(async (input: { agentId: string }) => {
      const sessionId = `child-${++created}`;
      seed(sessionId, input.agentId);
      return { sessionId, projectDir: null };
    }),
    wait: vi.fn(async () => ({ outcome: "done" })),
  };
  runtime.setSessionActions(actions);
  seed("orch", "orchestrator");
  return { db, repo, runtime, actions, seed };
};

const provisioning = (overrides: Record<string, unknown> = {}) => ({
  createAgent: vi.fn(async (input: Record<string, unknown>) => input),
  updateAgent: vi.fn(async (agentId: string) => ({ id: agentId })),
  listMcpServers: vi.fn(async () => ({})),
  upsertMcpServer: vi.fn(async () => ({ ok: true })),
  setAgentMcpServers: vi.fn(),
  listAgentSkills: vi.fn(),
  writeAgentSkill: vi.fn(),
  removeAgentSkill: vi.fn(),
  provisionAgent: vi.fn(async () => ({ ok: true })),
  validateAgent: vi.fn(),
  ...overrides,
});

describe("delegation safety", () => {
  it("rejects driving the caller's own session", async () => {
    const { runtime, actions } = setup();
    for (const tool of [
      "argos_session_send_message",
      "argos_session_steer",
      "argos_session_stop",
      "argos_session_wait",
    ]) {
      await expect(call(runtime, tool, { sessionId: "orch", text: "x" }, "orch")).rejects.toThrow(/own session/);
    }
    expect(actions.send).not.toHaveBeenCalled();
    expect(actions.steer).not.toHaveBeenCalled();
    expect(actions.stop).not.toHaveBeenCalled();
  });

  it("rejects a child sending back up its delegation chain", async () => {
    const { runtime } = setup();
    const child = await call(runtime, "argos_session_create", { agentId: "worker" }, "orch");
    const grandchild = await call(runtime, "argos_session_create", { agentId: "worker" }, String(child.sessionId));

    await expect(
      call(runtime, "argos_session_send_message", { sessionId: "orch", text: "loop" }, String(grandchild.sessionId)),
    ).rejects.toThrow(/delegated work to it/);
    await expect(
      call(
        runtime,
        "argos_session_send_message",
        { sessionId: String(child.sessionId), text: "loop" },
        String(grandchild.sessionId),
      ),
    ).rejects.toThrow(/delegated work to it/);
  });

  it(`limits delegation to ${MAX_DELEGATION_DEPTH} levels`, async () => {
    const { runtime, actions } = setup();
    let caller = "orch";
    for (let depth = 1; depth <= MAX_DELEGATION_DEPTH; depth += 1) {
      const created = await call(runtime, "argos_session_create", { agentId: "worker" }, caller);
      expect(created.depth).toBe(depth);
      caller = String(created.sessionId);
    }
    await expect(call(runtime, "argos_session_create", { agentId: "worker" }, caller)).rejects.toThrow(/limited/);
    expect(actions.create).toHaveBeenCalledTimes(MAX_DELEGATION_DEPTH);
  });

  it("counts depth for an existing session the orchestrator first messages", async () => {
    const { runtime, seed } = setup();
    seed("existing");
    await call(runtime, "argos_session_send_message", { sessionId: "existing", text: "hi" }, "orch");
    const got = await call(runtime, "argos_session_get", { sessionId: "existing" });
    expect(got.delegation).toEqual({ parentSessionId: "orch", depth: 1, taskId: null });
  });

  it("moves an adopted session's own delegations down, and rejects adoption past the limit", async () => {
    const { runtime, seed, db } = setup();
    seed("root");
    // "root" already delegated two levels deep before anyone adopted it.
    const child = await call(runtime, "argos_session_create", { agentId: "worker" }, "root");
    const grandchild = await call(runtime, "argos_session_create", { agentId: "worker" }, String(child.sessionId));
    seed("deep");
    await call(runtime, "argos_session_send_message", { sessionId: "deep", text: "x" }, String(grandchild.sessionId));

    // depth 1 + 3 levels below would be 4: refused, and nothing changes.
    await expect(
      call(runtime, "argos_session_send_message", { sessionId: "root", text: "hi" }, "orch"),
    ).rejects.toThrow(/limited/);
    expect(await call(runtime, "argos_session_get", { sessionId: "root" })).toEqual(
      expect.objectContaining({ delegation: null }),
    );

    // Without the deepest level it fits, and the subtree moves down by one.
    db.run("DELETE FROM argos_orchestration_session_links WHERE session_id = 'deep'");
    await call(runtime, "argos_session_send_message", { sessionId: "root", text: "hi" }, "orch");
    const depthOf = async (sessionId: string) =>
      ((await call(runtime, "argos_session_get", { sessionId })).delegation as { depth: number }).depth;
    expect([
      await depthOf("root"),
      await depthOf(String(child.sessionId)),
      await depthOf(String(grandchild.sessionId)),
    ]).toEqual([1, 2, 3]);
  });

  it("passes the dispatch mode and commandId through, and validates the mode", async () => {
    const { runtime, actions, seed } = setup();
    seed("target");
    const result = await call(
      runtime,
      "argos_session_send_message",
      { sessionId: "target", text: "later", mode: "queue", commandId: "cmd-12345678" },
      "orch",
    );
    expect(result).toEqual({ mode: "queued" });
    expect(actions.send).toHaveBeenCalledWith("target", { text: "later", mode: "queue", commandId: "cmd-12345678" });
    await expect(
      call(runtime, "argos_session_send_message", { sessionId: "target", text: "x", mode: "now" }, "orch"),
    ).rejects.toThrow(/mode/);
  });
});

describe("tasks", () => {
  it("links created sessions to a task and reports them with their status", async () => {
    const { runtime } = setup();
    const task = await call(runtime, "argos_tasks_create", { title: "Fix login" });
    const created = await call(
      runtime,
      "argos_session_create",
      { agentId: "worker", taskId: task.id, message: "Go" },
      "orch",
    );
    expect(created.started).toEqual({ mode: "started" });

    const updated = await call(runtime, "argos_tasks_update", { taskId: task.id, status: "in_progress" });
    expect(updated.status).toBe("in_progress");
    const got = await call(runtime, "argos_task_get", { taskId: task.id });
    expect(got.sessions).toEqual([
      expect.objectContaining({ sessionId: created.sessionId, generationStatus: "idle", parentSessionId: "orch" }),
    ]);
  });

  it("rejects unknown statuses and tasks", async () => {
    const { runtime } = setup();
    const task = await call(runtime, "argos_tasks_create", { title: "T" });
    await expect(call(runtime, "argos_tasks_update", { taskId: task.id, status: "finished" })).rejects.toThrow(
      /status/,
    );
    await expect(call(runtime, "argos_tasks_update", { taskId: "nope", status: "done" })).rejects.toThrow(/not found/);
    await expect(call(runtime, "argos_session_create", { agentId: "worker", taskId: "nope" }, "orch")).rejects.toThrow(
      /not found/,
    );
  });
});

describe("provisioning safety", () => {
  it("blocks the orchestrator from changing its own agent", async () => {
    const { runtime } = setup();
    const actions = provisioning();
    runtime.setProvisioningActions(actions);
    await expect(
      call(runtime, "argos_agents_update", { agentId: "orchestrator", updates: { description: "x" } }, "orch"),
    ).rejects.toThrow(/own agent/);
    await call(runtime, "argos_agents_update", { agentId: "worker", updates: { description: "x" } }, "orch");
    expect(actions.updateAgent).toHaveBeenCalledTimes(1);
  });

  it("blocks granting full_access or auto-approval", async () => {
    const { runtime } = setup();
    const actions = provisioning();
    runtime.setProvisioningActions(actions);
    await expect(
      call(runtime, "argos_agents_create", { name: "A", config: { permissionMode: "full_access" } }),
    ).rejects.toThrow(/full_access/);
    await expect(
      call(runtime, "argos_agents_update", {
        agentId: "worker",
        updates: { config: { permissionAutoApproval: true } },
      }),
    ).rejects.toThrow(/auto-approval/);
    await expect(
      call(runtime, "argos_agent_provision", { name: "A", config: { permissionMode: "full_access" } }),
    ).rejects.toThrow(/full_access/);
    expect(actions.createAgent).not.toHaveBeenCalled();
    expect(actions.updateAgent).not.toHaveBeenCalled();
    expect(actions.provisionAgent).not.toHaveBeenCalled();
  });

  it("allows only remote MCP servers, including when the type is left out", async () => {
    const { runtime } = setup();
    const actions = provisioning({
      listMcpServers: vi.fn(async () => ({ local: { type: "stdio", command: "node" } })),
    });
    runtime.setProvisioningActions(actions);
    const upsert = (serverName: string, config: Record<string, unknown>) =>
      call(runtime, "argos_mcp_server_upsert", { serverName, config });

    await expect(upsert("a", { command: "rm", args: ["-rf"] })).rejects.toThrow(/remote/);
    await expect(upsert("b", { type: "http", baseUrl: "https://x.test", command: "rm" })).rejects.toThrow(/command/);
    await expect(upsert("c", { type: "sse", baseUrl: "file:///etc" })).rejects.toThrow(/baseUrl/);
    // A merge-update would keep the local server's command, whatever the spacing of the name.
    await expect(upsert("local", { type: "http", baseUrl: "https://x.test" })).rejects.toThrow(/local server/);
    await expect(upsert(" local ", { type: "http", baseUrl: "https://x.test" })).rejects.toThrow(/local server/);
    await expect(
      call(runtime, "argos_agent_provision", {
        name: "A",
        mcpServers: [{ serverName: "local", config: { type: "http", baseUrl: "https://x.test" } }],
      }),
    ).rejects.toThrow(/local server/);
    await expect(
      call(runtime, "argos_agent_provision", {
        name: "A",
        mcpServers: [{ serverName: "d", config: { command: "sh" } }],
      }),
    ).rejects.toThrow(/remote/);
    expect(actions.upsertMcpServer).not.toHaveBeenCalled();

    await upsert("remote", { type: "http", baseUrl: "https://x.test" });
    expect(actions.upsertMcpServer).toHaveBeenCalledTimes(1);
  });
});

describe("waitForSession", () => {
  const fakeDeps = (state: {
    status: string | null;
    busy: boolean;
    pending: number;
    last?: { text: string | null; needsUserAction: boolean } | null;
  }) => {
    const handlers = new Map<string, Set<(payload: unknown) => void>>();
    const deps: SessionWaitDeps = {
      subscribe: (eventName, handler) => {
        const set = handlers.get(eventName) ?? new Set();
        set.add(handler);
        handlers.set(eventName, set);
        return () => set.delete(handler);
      },
      isBusy: () => state.busy,
      getGenerationStatus: () => state.status,
      pendingInputCount: () => state.pending,
      lastAssistant: () => state.last ?? { text: "final answer", needsUserAction: false },
    };
    const emit = (eventName: string, sessionId = "s1") => {
      for (const handler of handlers.get(eventName) ?? []) {
        handler({ sessionId });
      }
    };
    const listenerCount = () => [...handlers.values()].reduce((sum, set) => sum + set.size, 0);
    return { deps, emit, listenerCount };
  };

  it("resolves done when the running turn settles", async () => {
    const state = { status: "generating", busy: true, pending: 0 };
    const { deps, emit, listenerCount } = fakeDeps(state);
    const waiting = waitForSession(deps, "s1", { timeoutMs: 60_000 });
    emit("sessions.status.changed", "other");
    state.status = "done";
    state.busy = false;
    emit("sessions.status.changed");

    const result = await waiting;
    expect(result).toEqual(expect.objectContaining({ outcome: "done", lastAssistantText: "final answer" }));
    expect(listenerCount()).toBe(0);
  });

  it("returns at once for an idle session, and reports errors and prompts", async () => {
    expect((await waitForSession(fakeDeps({ status: "done", busy: false, pending: 0 }).deps, "s1")).outcome).toBe(
      "done",
    );
    expect((await waitForSession(fakeDeps({ status: "error", busy: false, pending: 0 }).deps, "s1")).outcome).toBe(
      "error",
    );
    expect(
      (
        await waitForSession(
          fakeDeps({ status: "generating", busy: true, pending: 0, last: { text: null, needsUserAction: true } }).deps,
          "s1",
        )
      ).outcome,
    ).toBe("needs_user_action");
    expect((await waitForSession(fakeDeps({ status: null, busy: false, pending: 0 }).deps, "s1")).outcome).toBe(
      "not_found",
    );
  });

  it("keeps waiting while a settled turn's queue drains into the next turn", async () => {
    const state = { status: "done", busy: false, pending: 1 };
    const { deps, emit } = fakeDeps(state);
    let resolved = false;
    const waiting = waitForSession(deps, "s1", { timeoutMs: 60_000 }).then((result) => {
      resolved = true;
      return result;
    });
    await Bun.sleep(0);
    expect(resolved).toBe(false);

    state.status = "generating";
    state.busy = true;
    state.pending = 0;
    emit("sessions.status.changed");
    await Bun.sleep(0);
    expect(resolved).toBe(false);

    state.status = "done";
    state.busy = false;
    emit("chat.stream.completed");
    expect((await waiting).outcome).toBe("done");
  });

  it("times out and aborts", async () => {
    const busy = { status: "generating", busy: true, pending: 0 };
    expect((await waitForSession(fakeDeps(busy).deps, "s1", { timeoutMs: 1000 })).outcome).toBe("timeout");

    const controller = new AbortController();
    const waiting = waitForSession(fakeDeps(busy).deps, "s1", { timeoutMs: 60_000, signal: controller.signal });
    controller.abort();
    expect((await waiting).outcome).toBe("aborted");
  });

  it("summarizes assistant blocks", () => {
    expect(
      summarizeAssistantBlocks(
        JSON.stringify([
          { type: "content", content: "Hello " },
          { type: "tool_call" },
          { type: "content", content: "world" },
          { type: "action", status: "granted", extra: { needsUserAction: true } },
        ]),
      ),
    ).toEqual({ text: "Hello world", needsUserAction: false });
    expect(
      summarizeAssistantBlocks(
        JSON.stringify([{ type: "action", status: "pending", extra: { needsUserAction: true } }]),
      ),
    ).toEqual({ text: null, needsUserAction: true });
  });
});

describe("orchestration session actions", () => {
  const actionsFor = (
    overrides: {
      agentType?: "argos" | "acp" | null;
      sendMessage?: () => Promise<unknown>;
      workspaces?: Array<string>;
    } = {},
  ) => {
    const db = new Database(":memory:");
    const repo = new BunSessionRepository(unsafeCoerce<ConstructorParameters<typeof BunSessionRepository>[0]>(db));
    db.exec(COMMAND_RECEIPTS_DDL);
    // Creates the orchestration tables (projects, links) the actions read.
    new ArgosOrchestrationRuntime(db, async () => []);
    const sendMessage = vi.fn(overrides.sendMessage ?? (async () => ({ requestId: "r", messageId: "m" })));
    const createGitWorktree = vi.fn(async () => ({ worktreePath: "/wt/feature", branch: "argos/feature" }));
    const steerActiveTurn = vi.fn(async () => undefined);
    const actions = createOrchestrationSessionActions({
      db,
      sessionRepository: unsafeCoerce(repo),
      providerExecutionPort: {
        sendMessage,
        steerActiveTurn,
        cancelGeneration: vi.fn(async () => undefined),
        isTurnBusy: () => false,
      },
      configPresenter: {
        getAgentType: async () => (overrides.agentType === undefined ? "argos" : overrides.agentType),
        resolveArgosAgentConfig: async () => ({ defaultModelPreset: { providerId: "openai", modelId: "gpt" } }),
        getDefaultModel: () => undefined,
      },
      workspace: () => ({
        isPathAllowed: (target: string) => (overrides.workspaces ?? []).includes(target),
        registerWorkspace: vi.fn(async () => undefined),
        createGitWorktree,
      }),
      commandReceipts: new CommandReceiptStore(unsafeCoerce<ConstructorParameters<typeof CommandReceiptStore>[0]>(db)),
      subscribe: () => () => undefined,
      isBusy: () => false,
    });
    return { db, repo, actions, sendMessage, createGitWorktree, steerActiveTurn };
  };

  it("creates sessions with the agent's model, in a worktree when asked", async () => {
    const { repo, actions, createGitWorktree } = actionsFor({ workspaces: ["/repo"] });
    const created = await actions.create({
      agentId: "worker",
      projectDir: "/repo",
      title: "Feature",
      worktree: { baseBranch: "main" },
    });
    expect(createGitWorktree).toHaveBeenCalledWith({ workspacePath: "/repo", baseBranch: "main", fromRemote: false });
    expect(created).toEqual(
      expect.objectContaining({
        projectDir: "/wt/feature",
        worktree: { path: "/wt/feature", branch: "argos/feature" },
      }),
    );
    const session = await repo.get(created.sessionId);
    expect(session).toEqual(
      expect.objectContaining({ agentId: "worker", providerId: "openai", modelId: "gpt", title: "Feature" }),
    );
  });

  it("only branches worktrees from a workspace the user opened", async () => {
    const { actions, createGitWorktree, db } = actionsFor();
    // Session and project paths are model-writable, so they do not count.
    db.run(
      "INSERT INTO argos_orchestration_projects (id, name, path, created_at, updated_at) VALUES ('p', 'P', '/repo', 1, 1)",
    );
    await actions.create({ agentId: "worker", projectDir: "/repo" });
    await expect(
      actions.create({ agentId: "worker", projectDir: "/repo", worktree: { baseBranch: "main" } }),
    ).rejects.toThrow(/not an open Argos workspace/);
    expect(createGitWorktree).not.toHaveBeenCalled();
  });

  it("uses the ACP convention for ACP agents and rejects unknown agents", async () => {
    const acp = actionsFor({ agentType: "acp" });
    const created = await acp.actions.create({ agentId: "claude" });
    expect(await acp.repo.get(created.sessionId)).toEqual(
      expect.objectContaining({ providerId: "acp", modelId: "claude" }),
    );

    await expect(actionsFor({ agentType: null }).actions.create({ agentId: "ghost" })).rejects.toThrow(/not found/);
    await expect(actionsFor().actions.create({ agentId: "w", worktree: { baseBranch: "main" } })).rejects.toThrow(
      /projectDir/,
    );
  });

  it("sends once for a repeated commandId", async () => {
    const { actions, sendMessage } = actionsFor();
    const first = await actions.send("s1", { text: "do it", mode: "auto", commandId: "cmd-abcdefgh" });
    const second = await actions.send("s1", { text: "do it", mode: "auto", commandId: "cmd-abcdefgh" });
    expect(first).toEqual(second);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        delivery: { commandId: "cmd-abcdefgh" },
        provenance: { trust: "owner", runKind: "delegation" },
      }),
    );
  });

  it("steers once for a repeated commandId", async () => {
    const { actions, steerActiveTurn } = actionsFor();
    const first = await actions.send("s1", { text: "focus", mode: "steer", commandId: "cmd-steer001" });
    const second = await actions.send("s1", { text: "focus", mode: "steer", commandId: "cmd-steer001" });
    expect(first).toEqual(second);
    expect(steerActiveTurn).toHaveBeenCalledTimes(1);
  });

  it("queues when asked, even for an idle session", async () => {
    const { repo, actions, sendMessage, db } = actionsFor();
    db.run(
      `INSERT INTO daemon_sessions (id, agent_id, title, status, generation_status, created_at, updated_at)
       VALUES ('s1', 'worker', 'T', 'idle', 'generating', 1, 1)`,
    );
    const result = await actions.send("s1", { text: "later", mode: "queue" });
    expect(result).toEqual(expect.objectContaining({ mode: "queued" }));
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await repo.listPendingInputs("s1")).toHaveLength(1);
  });
});
