import { describe, expect, it } from "vitest";
import {
  agent as createAcpAgentApp,
  client as createAcpClientApp,
  methods,
  ndJsonStream,
  McpOverAcpCaller,
} from "@agentclientprotocol/sdk/unstable";
import { InMemoryMcpBridge } from "../../../../../../../packages/acp-runtime/src/mcp/inMemoryMcpBridge";
import { filterMcpServersByTransportSupport } from "../../../../../../../packages/acp-runtime/src/protocol/mcpTransportFilter";
import { ArtifactsServer } from "../../../../../../../packages/mcp-runtime/src/inMemory/artifactsServer";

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

describe("InMemoryMcpBridge (MCP-over-ACP)", () => {
  it("serves tools/list and tools/call of a real in-memory server to an agent", async () => {
    const ownedSessions = new Set(["sess-1"]);
    let builds = 0;
    const bridge = new InMemoryMcpBridge({
      createServer: (name) => {
        if (name !== "Artifacts") return null;
        builds += 1;
        return new ArtifactsServer().server;
      },
      isSessionOnConnection: (_ctx, sessionId) => ownedSessions.has(sessionId),
    });
    const { caller, agentConnection, clientConnection } = connectPair(bridge);

    const declaration = bridge.declare(clientConnection.agent, "Artifacts", [], {});
    expect(declaration).toMatchObject({ type: "acp", name: "Artifacts" });
    // Declaring again on the same connection reuses the registration.
    expect(bridge.declare(clientConnection.agent, "Artifacts", [], {})).toEqual(declaration);

    const listed = await caller.request(
      agentConnection.client,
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
    const called = await caller.request(
      agentConnection.client,
      declaration!.serverId,
      "tools/call",
      { name: toolName, arguments: {} },
      { sessionId: "sess-1" },
    );
    expect("error" in called && called.error).toBeFalsy();
    expect((called as { result: { content: unknown[] } }).result.content.length).toBeGreaterThan(0);
    // One validation build at declare time, then a fresh server per request.
    expect(builds).toBeGreaterThanOrEqual(3);

    await bridge.disposeConnection(clientConnection.agent);
  });

  it("rejects a session the connection does not own, but serves announced subagent children", async () => {
    const bridge = new InMemoryMcpBridge({
      createServer: () => new ArtifactsServer().server,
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

describe("filterMcpServersByTransportSupport", () => {
  const acpServer = { type: "acp" as const, name: "Artifacts", serverId: "s1" };

  it("keeps acp declarations only for agents that support MCP-over-ACP", () => {
    expect(filterMcpServersByTransportSupport([acpServer], { acp: true })).toEqual([acpServer]);
    expect(filterMcpServersByTransportSupport([acpServer], { http: true })).toEqual([]);
    expect(filterMcpServersByTransportSupport([acpServer], undefined)).toEqual([]);
  });
});
