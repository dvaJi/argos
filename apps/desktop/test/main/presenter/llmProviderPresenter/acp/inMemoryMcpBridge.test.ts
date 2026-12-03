import { describe, expect, it, vi } from "vitest";
import { Server } from "@modelcontextprotocol/server";
import {
  agent as createAcpAgentApp,
  client as createAcpClientApp,
  methods,
  ndJsonStream,
  McpOverAcpCaller,
} from "@agentclientprotocol/sdk/unstable";
import {
  InMemoryMcpBridge,
  filterMcpServersByTransportSupport,
  type InMemoryMcpServerFactory,
} from "@argos/acp-runtime";
import { AcpSessionManager } from "@argos/acp-runtime/session/acpSessionManager";
import { ArtifactsServer, DeepResearchServer } from "@argos/mcp-runtime";
import { ToolsCallParamsSchema, ToolsListParamsSchema } from "@argos/mcp-runtime/protocol/v2-schemas";

/**
 * Wires a real Argos-style client app (the same `mcp/message` handler
 * AcpProcessManager registers) to a fake agent that uses the SDK's
 * McpOverAcpCaller, over an in-process stream pair, and serves a real Argos
 * in-memory MCP server through it.
 */
function connectPair(bridge: InMemoryMcpBridge) {
  const toAgent = new TransformStream<Uint8Array, Uint8Array>();
  const toClient = new TransformStream<Uint8Array, Uint8Array>();

  const caller = new McpOverAcpCaller({ clientInfo: { name: "fake-agent", version: "1" } });
  const agentConnection = createAcpAgentApp()
    .onNotification(methods.agent.mcp.message, caller.handleNotification)
    .connect(ndJsonStream(toClient.writable, toAgent.readable));

  const clientConnection = createAcpClientApp({ name: "Argos" })
    .onRequest(methods.client.mcp.message, (ctx) => bridge.provider.handleRequest(ctx))
    .connect(ndJsonStream(toAgent.writable, toClient.readable));

  return { caller, agentConnection, clientConnection };
}

type RpcResult = { result: { content: Array<{ text: string }> } };

const callTool = (pair: ReturnType<typeof connectPair>, serverId: string, name: string, args: object) =>
  pair.caller.request(
    pair.agentConnection.client,
    serverId,
    "tools/call",
    { name, arguments: args },
    { sessionId: "sess-1" },
  ) as Promise<RpcResult>;

/**
 * A server with state that must outlive a request, built the way Argos
 * in-memory servers are: a fresh low-level `Server` per build, the durable
 * part taken from the registration's shared state.
 */
const statefulServer: InMemoryMcpServerFactory = (_name, _args, _env, shared) => {
  const store = shared.get("store", () => new Map<string, string>());
  const server = new Server({ name: "stateful", version: "1" }, { capabilities: { tools: {} } });
  server.setRequestHandler("tools/list", { params: ToolsListParamsSchema }, async () => ({
    tools: [
      {
        name: "put",
        inputSchema: {
          type: "object",
          properties: { key: { type: "string" }, value: { type: "string" } },
          required: ["key", "value"],
        },
      },
      {
        name: "get",
        inputSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
      },
    ],
  }));
  server.setRequestHandler("tools/call", { params: ToolsCallParamsSchema }, async (params) => {
    const { key, value } = (params.arguments ?? {}) as { key?: string; value?: string };
    if (params.name === "put") {
      store.set(String(key), String(value));
      return { content: [{ type: "text", text: "stored" }] };
    }
    return { content: [{ type: "text", text: store.get(String(key)) ?? "missing" }] };
  });
  return { server };
};

describe("InMemoryMcpBridge (MCP-over-ACP)", () => {
  it("serves tools/list and tools/call of a real in-memory server to an agent", async () => {
    const ownedSessions = new Set(["sess-1"]);
    let builds = 0;
    const bridge = new InMemoryMcpBridge({
      createServer: (name) => {
        if (name !== "Artifacts") return null;
        builds += 1;
        return { server: new ArtifactsServer().server };
      },
      isSessionOnConnection: (_ctx, sessionId) => ownedSessions.has(sessionId),
    });
    const pair = connectPair(bridge);

    const declaration = bridge.declare(pair.clientConnection.agent, "Artifacts", [], {});
    expect(declaration).toMatchObject({ type: "acp", name: "Artifacts" });
    // Declaring again on the same connection reuses the registration.
    expect(bridge.declare(pair.clientConnection.agent, "Artifacts", [], {})).toEqual(declaration);

    const listed = await pair.caller.request(
      pair.agentConnection.client,
      declaration!.serverId,
      "tools/list",
      {},
      {
        sessionId: "sess-1",
      },
    );
    expect("error" in listed && listed.error).toBeFalsy();
    const tools = (listed as { result: { tools: Array<{ name: string }> } }).result.tools;
    expect(tools.length).toBeGreaterThan(0);

    const toolName = tools[0].name;
    const called = await callTool(pair, declaration!.serverId, toolName, { type: "html" });
    expect(called.result.content.length).toBeGreaterThan(0);
    // One validation build at declare time, then a fresh server per request.
    expect(builds).toBeGreaterThanOrEqual(3);

    await bridge.disposeConnection(pair.clientConnection.agent);
  });

  it("builds a fresh server per request and releases every build once its request is answered", async () => {
    // Deep research starts an interval in its constructor; a build that
    // outlived its request would keep that timer running forever.
    const builds: Array<{ destroy: ReturnType<typeof vi.fn> }> = [];
    const bridge = new InMemoryMcpBridge({
      createServer: () => {
        const handle = { server: new ArtifactsServer().server, destroy: vi.fn() };
        builds.push(handle);
        return handle;
      },
      isSessionOnConnection: () => true,
    });
    const pair = connectPair(bridge);
    const declaration = bridge.declare(pair.clientConnection.agent, "Artifacts", [], {})!;

    // The validation build is released right away.
    expect(builds).toHaveLength(1);
    expect(builds[0].destroy).toHaveBeenCalledTimes(1);

    await pair.caller.request(pair.agentConnection.client, declaration.serverId, "tools/list", {}, { sessionId: "s" });
    await callTool(pair, declaration.serverId, "get_artifact_instructions", { type: "html" });

    // One build per request, and none left alive.
    expect(builds).toHaveLength(3);
    expect(builds.map((build) => build.destroy.mock.calls.length)).toEqual([1, 1, 1]);

    await bridge.disposeConnection(pair.clientConnection.agent);
  });

  it("keeps state that must outlive a request in the registration's shared state", async () => {
    const bridge = new InMemoryMcpBridge({ createServer: statefulServer, isSessionOnConnection: () => true });
    const first = connectPair(bridge);
    const second = connectPair(bridge);
    const firstServer = bridge.declare(first.clientConnection.agent, "stateful", [], {})!;
    const secondServer = bridge.declare(second.clientConnection.agent, "stateful", [], {})!;

    expect((await callTool(first, firstServer.serverId, "put", { key: "k", value: "v" })).result.content[0].text).toBe(
      "stored",
    );
    // Served by the next request's fresh instance: a research session started
    // by one tool call has to be found by the next.
    expect((await callTool(first, firstServer.serverId, "get", { key: "k" })).result.content[0].text).toBe("v");
    // Another registration has its own state.
    expect((await callTool(second, secondServer.serverId, "get", { key: "k" })).result.content[0].text).toBe("missing");

    await bridge.disposeConnection(first.clientConnection.agent);
    await bridge.disposeConnection(second.clientConnection.agent);
  });

  it("disposes a registration's shared state with the registration", async () => {
    const disposeState = vi.fn();
    const bridge = new InMemoryMcpBridge({
      createServer: (_name, _args, _env, shared) => {
        shared.get("state", () => {
          shared.onDispose(disposeState);
          return {};
        });
        return { server: new ArtifactsServer().server };
      },
      isSessionOnConnection: () => true,
    });
    const pair = connectPair(bridge);
    bridge.declare(pair.clientConnection.agent, "Artifacts", [], {});

    expect(disposeState).not.toHaveBeenCalled();
    await bridge.disposeConnection(pair.clientConnection.agent);
    expect(disposeState).toHaveBeenCalledTimes(1);
  });

  it("rejects a session the connection does not own, but serves announced subagent children", async () => {
    const bridge = new InMemoryMcpBridge({
      createServer: () => ({ server: new ArtifactsServer().server }),
      isSessionOnConnection: (_ctx, sessionId) => sessionId === "parent",
    });
    const { caller, agentConnection, clientConnection } = connectPair(bridge);
    const declaration = bridge.declare(clientConnection.agent, "Artifacts", [], {})!;

    await expect(
      caller.request(agentConnection.client, declaration.serverId, "tools/list", {}, { sessionId: "intruder" }),
    ).rejects.toThrow();

    bridge.recordChildSession("parent", "child");
    const fromChild = await caller.request(
      agentConnection.client,
      declaration.serverId,
      "tools/list",
      {},
      {
        sessionId: "child",
      },
    );
    expect("error" in fromChild && fromChild.error).toBeFalsy();

    bridge.forgetSession("parent");
    await expect(
      caller.request(agentConnection.client, declaration.serverId, "tools/list", {}, { sessionId: "child" }),
    ).rejects.toThrow();

    await bridge.disposeConnection(clientConnection.agent);
  });

  it("does not declare servers the host cannot build", () => {
    const bridge = new InMemoryMcpBridge({
      createServer: (name) => {
        if (name === "braveSearch") throw new Error("Brave API Key is required");
        return null;
      },
      isSessionOnConnection: () => true,
    });
    const { clientConnection } = connectPair(bridge);
    expect(bridge.declare(clientConnection.agent, "braveSearch", [], {})).toBeNull();
    expect(bridge.declare(clientConnection.agent, "unknown", [], {})).toBeNull();
  });

  it("is disabled without a host factory", () => {
    const bridge = new InMemoryMcpBridge({ isSessionOnConnection: () => true });
    expect(bridge.enabled).toBe(false);
  });
});

describe("in-memory servers over ACP", () => {
  it("receive the server config's env as configured, structured values included", async () => {
    // Knowledge servers (Dify, RAGFlow, FastGPT) read their `configs` array
    // from the env; a strings-only copy left them with nothing to query.
    const configs = [{ id: "kb-1", name: "Docs", enabled: true, apiKey: "k", baseUrl: "https://dify.example" }];
    const declareInMemoryMcpServer = vi.fn<(...args: unknown[]) => unknown>().mockReturnValue(null);
    const manager = new AcpSessionManager({
      providerId: "acp",
      processManager: { declareInMemoryMcpServer },
      sessionPersistence: null,
      configPresenter: {
        getAgentMcpSelections: async () => ["difyKnowledge"],
        getMcpServers: async () => ({
          difyKnowledge: { type: "inmemory", args: [], env: { DIFY_API_KEY: "k", configs } },
        }),
      },
      lifecycle: { onBeforeQuit: () => () => undefined },
    } as never);

    await manager.resolveMcpServersForAgent(
      "agent",
      { acp: true } as never,
      { mcpCapabilities: { acp: true } } as never,
    );

    expect(declareInMemoryMcpServer).toHaveBeenCalledWith(expect.anything(), "difyKnowledge", [], {
      DIFY_API_KEY: "k",
      configs,
    });
  });

  it("DeepResearchServer shares sessions across per-request instances and starts no timer for them", () => {
    vi.useFakeTimers();
    try {
      // The registration's shared state, as the bridge hands it to each build.
      const state = {
        values: new Map<string, unknown>(),
        get<T>(key: string, create: () => T): T {
          if (!this.values.has(key)) this.values.set(key, create());
          return this.values.get(key) as T;
        },
        onDispose() {},
      };

      // Standalone (one long-lived instance over the in-process transport).
      const standalone = new DeepResearchServer({ BOCHA_API_KEY: "k" });
      expect(vi.getTimerCount()).toBe(1);
      (standalone as never as { createSession(q: string): unknown }).createSession("q");
      expect(standalone.getSessionStats().total_sessions).toBe(1);
      standalone.destroy();
      expect(vi.getTimerCount()).toBe(0);
      expect(standalone.getSessionStats().total_sessions).toBe(0);

      // Shared (a fresh instance per request): no per-instance timer, and a
      // session created by one instance is seen (and kept) by the next.
      const first = new DeepResearchServer({ BOCHA_API_KEY: "k" }, undefined, state);
      expect(vi.getTimerCount()).toBe(0);
      (first as never as { createSession(q: string): unknown }).createSession("q");
      first.destroy();
      const second = new DeepResearchServer({ BOCHA_API_KEY: "k" }, undefined, state);
      expect(second.getSessionStats().total_sessions).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("filterMcpServersByTransportSupport", () => {
  const acpServer = { type: "acp" as const, name: "Artifacts", serverId: "s1" };

  it("keeps acp declarations only for agents that support MCP-over-ACP", () => {
    expect(filterMcpServersByTransportSupport([acpServer], { acp: true })).toEqual([acpServer]);
    expect(filterMcpServersByTransportSupport([acpServer], { http: true })).toEqual([]);
    expect(filterMcpServersByTransportSupport([acpServer], undefined)).toEqual([]);
  });
});
