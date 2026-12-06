import { AsyncLocalStorage } from "node:async_hooks";
import { McpOverAcpProvider } from "@agentclientprotocol/sdk/unstable";
import type {
  HasConnectionContext,
  McpAdmissionRequest,
  McpServerAcpDeclaration,
  McpServerRegistration,
} from "@agentclientprotocol/sdk/unstable";
import { fromMcpServer } from "@agentclientprotocol/sdk/experimental/mcp-server";
import type { McpServerAdapter } from "@agentclientprotocol/sdk/experimental/mcp-server";

/** What the host builds for one request of an in-memory MCP server. */
export interface InMemoryMcpServerHandle {
  /** The low-level `@modelcontextprotocol/server` `Server` to serve. */
  server: unknown;
  /** Releases what this build holds (timers, connections). */
  destroy?(): void;
}

/**
 * Builds one instance of an Argos `inmemory` MCP server for an `inmemory` MCP
 * config, or returns null when the host has none for it. Throws when the
 * config is invalid (for example a missing API key).
 *
 * Called for every request: the MCP SDK requires a fresh `Server` per request,
 * so state that must outlive a request goes into `shared`.
 */
export type InMemoryMcpServerFactory = (
  name: string,
  args: Array<string>,
  env: Record<string, unknown>,
  shared: InMemoryMcpSharedState,
) => InMemoryMcpServerHandle | null;

/**
 * State owned by a registration and handed to every build of it. Servers keep
 * what must survive a request here; the bridge disposes it with the
 * registration. Structurally the same as mcp-runtime's
 * `InMemoryServerSharedState`, which the servers take.
 */
export class InMemoryMcpSharedState {
  private readonly values = new Map<string, unknown>();
  private readonly disposers: Array<() => void> = [];

  get<T>(key: string, create: () => T): T {
    if (!this.values.has(key)) {
      this.values.set(key, create());
    }
    return this.values.get(key) as T;
  }

  onDispose(dispose: () => void): void {
    this.disposers.push(dispose);
  }

  dispose(): void {
    const pending = this.disposers.splice(0);
    this.values.clear();
    for (const dispose of pending) {
      dispose();
    }
  }
}

type ServerFactoryResult = ReturnType<Parameters<typeof fromMcpServer>[0]>;

type Registration = {
  registration: McpServerRegistration;
  adapter: McpServerAdapter;
  shared: InMemoryMcpSharedState;
};

type ConnectionEntry = {
  registrations: Map<string, Registration>;
};

/**
 * Builds made for the request being served right now, on this async context,
 * so each can be released as soon as that request is answered.
 */
const buildsForCurrentRequest = new AsyncLocalStorage<Array<InMemoryMcpServerHandle>>();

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
 * request pipeline requires; state that must outlive a request lives in the
 * registration's shared state, and every build is released once its request
 * is answered.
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
    args: Array<string>,
    env: Record<string, unknown>,
  ): McpServerAcpDeclaration | null {
    const createServer = this.options.createServer;
    if (!createServer) {
      return null;
    }

    let entry = this.connections.get(connection);
    if (!entry) {
      entry = { registrations: new Map() };
      this.connections.set(connection, entry);
    }
    const existing = entry.registrations.get(name);
    if (existing) {
      return existing.registration.declaration;
    }

    const shared = new InMemoryMcpSharedState();
    // Build one instance up front so an invalid config (missing API key, no
    // knowledge base) is reported here instead of failing every request.
    try {
      const probe = createServer(name, args, env, shared);
      if (!probe) {
        return null;
      }
      probe.destroy?.();
    } catch (error) {
      console.warn(`[ACP] In-memory MCP server ${name} is not available over ACP:`, error);
      return null;
    }

    const adapter = fromMcpServer((): ServerFactoryResult => {
      const handle = createServer(name, args, env, shared);
      if (!handle) {
        throw new Error(`In-memory MCP server ${name} is no longer available`);
      }
      buildsForCurrentRequest.getStore()?.push(handle);
      return handle.server as ServerFactoryResult;
    });
    const registration = this.provider.registerServer(connection, {
      name,
      handler: (cx) => this.serving(adapter, cx),
      admit: (request) => this.admit(connection, request),
    });
    entry.registrations.set(name, { registration, adapter, shared });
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
      if (parent === sessionId) {
        this.childSessions.delete(child);
      }
    }
  }

  /** Disposes every registration of a connection (agent process gone). */
  async disposeConnection(connection: HasConnectionContext): Promise<void> {
    const entry = this.connections.get(connection);
    if (!entry) {
      return;
    }
    this.connections.delete(connection);
    const registrations = [...entry.registrations.values()];
    await Promise.allSettled(
      registrations.flatMap(({ registration, adapter }) => [registration.dispose(), adapter.close()]),
    );
    for (const { shared } of registrations) {
      shared.dispose();
    }
  }

  /**
   * Answers one `mcp/message` request and releases every build the SDK made
   * for it, so a per-request instance never outlives its request (deep
   * research starts an interval in its constructor).
   */
  private serving(adapter: McpServerAdapter, cx: Parameters<McpServerAdapter["handler"]>[0]) {
    const builds: Array<InMemoryMcpServerHandle> = [];
    return buildsForCurrentRequest.run(builds, async () => {
      try {
        return await adapter.handler(cx);
      } finally {
        for (const build of builds) {
          build.destroy?.();
        }
      }
    });
  }

  /**
   * A request that names a session must name one this connection owns, or a
   * child session one of them announced. `sessionId` is the agent's claim,
   * not a credential. Requests without a session are served: the server was
   * only declared on this connection, so they stay scoped to this agent.
   */
  private admit(connection: HasConnectionContext, request: McpAdmissionRequest): void {
    const sessionId = request.sessionId;
    if (!sessionId) {
      return;
    }
    if (!this.isOwnedSession(connection, sessionId)) {
      request.rejectSession();
    }
  }

  private isOwnedSession(connection: HasConnectionContext, sessionId: string): boolean {
    const seen = new Set<string>();
    let current: string | undefined = sessionId;
    while (current && !seen.has(current)) {
      if (this.options.isSessionOnConnection(connection, current)) {
        return true;
      }
      seen.add(current);
      current = this.childSessions.get(current);
    }
    return false;
  }
}
