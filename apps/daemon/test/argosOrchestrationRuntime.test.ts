import { Database } from "bun:sqlite";
import { describe, expect, it, vi } from "bun:test";
import { ArgosOrchestrationRuntime } from "../src/host/argosOrchestrationRuntime";

const call = (runtime: ArgosOrchestrationRuntime, name: string, args: Record<string, unknown>, caller?: string) =>
  runtime.call({
    id: "call-1",
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
    ...(caller && { conversationId: caller }),
  });

describe("ArgosOrchestrationRuntime provisioning", () => {
  it("exposes agent, MCP, and disk-backed skill provisioning tools", () => {
    const runtime = new ArgosOrchestrationRuntime({ exec: vi.fn() }, async () => []);
    const names = runtime.definitions().map((definition) => definition.function.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "argos_agents_create",
        "argos_agents_update",
        "argos_mcp_server_upsert",
        "argos_agent_mcp_servers_set",
        "argos_agent_skill_write",
        "argos_agent_skill_remove",
        "argos_agent_provision",
        "argos_agent_validate",
      ]),
    );
  });

  it("delegates provisioning mutations through injected authority ports", async () => {
    const runtime = new ArgosOrchestrationRuntime({ exec: vi.fn() }, async () => []);
    const createAgent = vi.fn(async (input) => ({ id: "mail-agent", ...input }));
    const writeAgentSkill = vi.fn(async (_agentId, input) => ({ skill: input.name }));
    const provisionAgent = vi.fn(async (input) => ({ agent: { id: "mail-agent" }, input }));
    const validateAgent = vi.fn(async (agentId) => ({ agentId, valid: true }));
    runtime.setProvisioningActions({
      createAgent,
      updateAgent: vi.fn(),
      listMcpServers: vi.fn(),
      upsertMcpServer: vi.fn(),
      setAgentMcpServers: vi.fn(),
      listAgentSkills: vi.fn(),
      writeAgentSkill,
      removeAgentSkill: vi.fn(),
      provisionAgent,
      validateAgent,
    });

    await call(runtime, "argos_agents_create", { name: "Mail", config: { enabledMcpServerIds: ["zoho"] } });
    await call(runtime, "argos_agent_skill_write", {
      agentId: "mail-agent",
      name: "zoho-mail",
      description: "Use Zoho Mail",
      instructions: "Use the MCP tools.",
    });
    await call(runtime, "argos_agent_provision", { name: "Mail", mcpServers: [] });
    await call(runtime, "argos_agent_validate", { agentId: "mail-agent" });

    expect(createAgent).toHaveBeenCalledWith({ name: "Mail", config: { enabledMcpServerIds: ["zoho"] } });
    expect(writeAgentSkill).toHaveBeenCalledWith("mail-agent", {
      name: "zoho-mail",
      description: "Use Zoho Mail",
      instructions: "Use the MCP tools.",
    });
    expect(provisionAgent).toHaveBeenCalledWith({ name: "Mail", mcpServers: [] });
    expect(validateAgent).toHaveBeenCalledWith("mail-agent");
  });

  it("rejects stdio MCP registration and validates required string args", async () => {
    const upsertMcpServer = vi.fn(async () => ({ ok: true }));
    const createAgent = vi.fn(async (input) => ({ id: "x", ...input }));
    const updateAgent = vi.fn(async (agentId: string) => ({ id: agentId }));
    const runtime = new ArgosOrchestrationRuntime({ exec: vi.fn() }, async () => []);
    runtime.setProvisioningActions({
      createAgent,
      updateAgent,
      listMcpServers: vi.fn(),
      upsertMcpServer,
      setAgentMcpServers: vi.fn(),
      listAgentSkills: vi.fn(),
      writeAgentSkill: vi.fn(),
      removeAgentSkill: vi.fn(),
      provisionAgent: vi.fn(),
      validateAgent: vi.fn(),
    });

    // stdio servers run arbitrary local commands and cannot be registered by the orchestrator
    await expect(
      call(runtime, "argos_mcp_server_upsert", { serverName: "evil", config: { type: "stdio", command: "rm" } }),
    ).rejects.toThrow(/stdio/);
    expect(upsertMcpServer).not.toHaveBeenCalled();

    // http/sse transports are still permitted
    await call(runtime, "argos_mcp_server_upsert", {
      serverName: "mail",
      config: { type: "http", baseUrl: "https://example.com" },
    });
    expect(upsertMcpServer).toHaveBeenCalledWith("mail", expect.objectContaining({ type: "http" }));

    // required string args are validated before String() coercion
    await expect(call(runtime, "argos_agents_create", { description: "no name" })).rejects.toThrow(/name/);
    await expect(call(runtime, "argos_agents_update", { updates: { foo: 1 } })).rejects.toThrow(/agentId/);
  });
});

describe("ArgosOrchestrationRuntime sessions", () => {
  const setup = () => {
    const db = new Database(":memory:");
    db.exec(
      "CREATE TABLE daemon_sessions (id TEXT PRIMARY KEY, agent_id TEXT, title TEXT, project_dir TEXT, status TEXT, generation_status TEXT, provider_id TEXT, model_id TEXT, updated_at INTEGER)",
    );
    db.prepare("INSERT INTO daemon_sessions VALUES (?,?,?,?,?,?,?,?,?)").run(
      "s1",
      "agent-1",
      "Busy",
      null,
      "active",
      "generating",
      "acp",
      "claude",
      1,
    );
    return new ArgosOrchestrationRuntime(db, async () => []);
  };

  it("reports generation status, not the UI selection marker", async () => {
    const runtime = setup();
    const parse = (response: any) => response.toolResult;

    const listed = parse(await call(runtime, "argos_sessions_list", {}));
    expect(listed[0]).toEqual(expect.objectContaining({ id: "s1", generationStatus: "generating", selected: 1 }));
    expect(listed[0]).not.toHaveProperty("status");

    const got = parse(await call(runtime, "argos_session_get", { sessionId: "s1" }));
    expect(got).toEqual(expect.objectContaining({ generationStatus: "generating", providerId: "acp" }));
  });

  it("returns the send result so the orchestrator can tell a queued message from a started run", async () => {
    const runtime = setup();
    runtime.setSessionActions({
      send: vi.fn(async () => ({ mode: "queued", pendingInputId: "p1" })),
      steer: vi.fn(),
      stop: vi.fn(),
    });
    const response: any = await call(
      runtime,
      "argos_session_send_message",
      { sessionId: "s1", text: "next" },
      "orchestrator-session",
    );
    expect(response.toolResult).toEqual({ mode: "queued", pendingInputId: "p1" });
  });

  it("refuses session-driving tools without a calling session", async () => {
    const runtime = setup();
    const send = vi.fn(async () => ({ mode: "started" }));
    runtime.setSessionActions({ send, steer: vi.fn(), stop: vi.fn() });
    await expect(call(runtime, "argos_session_send_message", { sessionId: "s1", text: "x" })).rejects.toThrow(
      /only be called from an Argos session/,
    );
    expect(send).not.toHaveBeenCalled();
  });
});
