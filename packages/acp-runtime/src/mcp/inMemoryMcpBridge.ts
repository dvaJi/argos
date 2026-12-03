import {
  McpOverAcpProvider,
  type HasConnectionContext,
  type McpAdmissionRequest,
  type McpServerAcpDeclaration,
  type McpServerRegistration,
} from "@agentclientprotocol/sdk/unstable";
import { fromMcpServer, type McpServerAdapter } from "@agentclientprotocol/sdk/experimental/mcp-server";

/**
 * Builds a fresh low-level `@modelcontextprotocol/server` `Server` for an
 * Argos `inmemory` MCP config, or returns null when the host has none for it.
 * Throws when the config is invalid (for example a missing API key).
 */
export type InMemoryMcpServerFactory = (name: string, args: string[], env: Record<string, string>) => unknown | null;

type ServerFactoryResult = ReturnType<Parameters<typeof fromMcpServer>[0]>;

type ConnectionEntry = {
  registrations: Map<string, { registration: McpServerRegistration; adapter: McpServerAdapter }>;
};

export interface InMemoryMcpBridgeOptions {
  createServer?: InMemoryMcpServerFactory;
  /**
   * Whether `sessionId` is an ACP session that this connection owns. Child
   * sessions announced through `subagent_update` are resolved by the bridge.
   */
  isSessionOnConnection: (connection: HasConnectionContext, sessionId: string) => boolean;
}

/**
 * Serves Argos in-memory MCP servers (built-in knowledge, web search, deep
 * research, Artifacts, ...) to ACP agents over MCP-over-ACP (`mcp/message`).
 *
 * Agents that advertise `mcpCapabilities.acp` receive a `type: "acp"`
 * declaration instead of having the server dropped. Each `mcp/message`
 * request is served by a fresh server instance, as the MCP 2026-07-28
 * request pipeline requires.
 */
export class InMemoryMcpBridge {
  readonly provider = new McpOverAcpProvider();
  private readonly connections = new Map<HasConnectionContext, ConnectionEntry>();
  /** child session id -> parent session id, from `subagent_update`. */
  private readonly childSessions = new Map<string, string>();

  constructor(private readonly options: InMemoryMcpBridgeOptions) {}

  get enabled(): boolean {
    return typeof this.options.createServer === "function";
  }

  /**
   * Registers (once per connection) the in-memory server `name` and returns
   * its ACP declaration, or null when the host cannot build it.
   */
  declare(
    connection: HasConnectionContext,
    name: string,
    args: string[],
    env: Record<string, string>,
  ): McpServerAcpDeclaration | null {
    const createServer = this.options.createServer;
    if (!createServer) return null;

    let entry = this.connections.get(connection);
    if (!entry) {
      entry = { registrations: new Map() };
      this.connections.set(connection, entry);
    }
    const existing = entry.registrations.get(name);
    if (existing) return existing.registration.declaration;

    // Build one instance up front so an invalid config (missing API key, no
    // knowledge base) is reported here instead of failing every request.
    try {
      if (!createServer(name, args, env)) return null;
    } catch (error) {
      console.warn(`[ACP] In-memory MCP server ${name} is not available over ACP:`, error);
      return null;
    }

    const adapter = fromMcpServer(() => {
      const server = createServer(name, args, env);
      if (!server) {
        throw new Error(`In-memory MCP server ${name} is no longer available`);
      }
      return server as ServerFactoryResult;
    });
    const registration = this.provider.registerServer(connection, {
      name,
      handler: adapter.handler,
      admit: (request) => this.admit(connection, request),
    });
    entry.registrations.set(name, { registration, adapter });
    return registration.declaration;
  }

  /** Records a child session announced by `subagent_update`. */
  recordChildSession(parentSessionId: string, childSessionId: string): void {
    if (parentSessionId && childSessionId && parentSessionId !== childSessionId) {
      this.childSessions.set(childSessionId, parentSessionId);
    }
  }

  forgetSession(sessionId: string): void {
    this.childSessions.delete(sessionId);
    for (const [child, parent] of this.childSessions) {
      if (parent === sessionId) this.childSessions.delete(child);
    }
  }

  /** Disposes every registration of a connection (agent process gone). */
  async disposeConnection(connection: HasConnectionContext): Promise<void> {
    const entry = this.connections.get(connection);
    if (!entry) return;
    this.connections.delete(connection);
    await Promise.allSettled(
      [...entry.registrations.values()].flatMap(({ registration, adapter }) => [
        registration.dispose(),
        adapter.close(),
      ]),
    );
  }

  /**
   * A request that names a session must name one this connection owns, or a
   * child session one of them announced. `sessionId` is the agent's claim,
   * not a credential. Requests without a session are served: the server was
   * only declared on this connection, so they stay scoped to this agent.
   */
  private admit(connection: HasConnectionContext, request: McpAdmissionRequest): void {
    const sessionId = request.sessionId;
    if (!sessionId) return;
    if (!this.isOwnedSession(connection, sessionId)) {
      request.rejectSession();
    }
  }

  private isOwnedSession(connection: HasConnectionContext, sessionId: string): boolean {
    const seen = new Set<string>();
    let current: string | undefined = sessionId;
    while (current && !seen.has(current)) {
      if (this.options.isSessionOnConnection(connection, current)) return true;
      seen.add(current);
      current = this.childSessions.get(current);
    }
    return false;
  }
}
