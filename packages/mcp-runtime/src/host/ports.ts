import type { MCPServerConfig } from "@argos/shared/presenter";
import type { PluginOwnedServerRegistration, PluginRuntimeStartReason } from "@argos/backend-core";
import type { InMemoryServerSharedState } from "../inMemory/sharedState";

/** An in-memory MCP server built by the host. */
export interface InMemoryMcpServer {
  startServer(transport: unknown): unknown;
  /** The low-level `Server`, for transports that drive it directly (MCP-over-ACP). */
  readonly server: unknown;
  /** Releases timers and other resources this instance holds. */
  destroy?(): void;
}

/** Paths the MCP runtime needs (replaces `app.getPath`/`app.getVersion`). */
export interface McpPathsPort {
  homeDir(): string;
  appVersion(): string;
}

/**
 * Resolves bundled runtime commands (node/uv/npx) for spawned MCP servers.
 * Replaces the Electron-coupled `RuntimeHelper` singleton.
 */
export interface McpRuntimePort {
  initializeRuntimes(): void;
  expandPath(target: string): string;
  processCommandWithArgs(command: string, args: Array<string>): { command: string; args: Array<string> };
  normalizePathEnv(paths: Array<string>): { key: string; value: string };
  getDefaultPaths(homeDir?: string): Array<string>;
  getBunRuntimePath(): string | null;
  getUvRuntimePath(): string | null;
  setBunRuntimePath(path: string | null): void;
  setUvRuntimePath(path: string | null): void;
}

/** Event broadcast + subscription (replaces `eventBus`). */
export interface McpEventPort {
  broadcast(channel: string, payload: unknown): void;
  broadcastError(channel: string, payload: unknown): void;
  subscribe(channel: string, handler: (payload: unknown) => void): () => void;
}

/** Outbound proxy resolution (replaces `#/presenter/proxyConfig`). */
export interface McpProxyPort {
  getProxyUrl(): string | null;
}

/**
 * Plugin-owned MCP runtime supervision (on-demand start, integrity launch
 * guards, static tool catalogs). Optional — hosts without plugin runtimes
 * simply omit it.
 */
export interface McpPluginRuntimePort {
  ensureRunning(serverName: string, reason: PluginRuntimeStartReason): Promise<void>;
  ownsServer(serverName: string): boolean;
  isServerAvailable(serverName: string): boolean;
  getOwnerPluginId(serverName: string): string | undefined;
  getRegistration(serverName: string): PluginOwnedServerRegistration | undefined;
  getAvailableToolCatalogs(): Array<PluginOwnedServerRegistration>;
}

/**
 * Host-specific service hooks. All optional — the runtime degrades gracefully
 * when a host cannot provide them (for example, when a host has no sampling
 * UI or no in-memory knowledge servers).
 */
export interface McpHostServices {
  /** MCP server requests LLM sampling; host resolves via UI + provider. */
  handleSamplingRequest?(payload: unknown): Promise<unknown>;
  cancelSamplingRequest?(requestId: string, reason?: string): Promise<void>;
  /** MCP server elicits structured input from the user; host resolves via UI. */
  handleElicitationRequest?(payload: unknown): Promise<unknown>;
  cancelElicitationRequest?(requestId: string, reason?: string): Promise<void>;
  /** Open a URL in the user's system browser (OAuth authorization step). */
  openExternal?(url: string): Promise<void>;
  /** Small persisted JSON values for MCP client state (OAuth tokens etc.). */
  readJsonFile?(key: string): Promise<unknown>;
  writeJsonFile?(key: string, value: unknown): Promise<void>;
  generateCompletionStandalone?(...args: Array<unknown>): Promise<string>;
  getProviderModels?(providerId: string): Array<unknown>;
  getCustomModels?(providerId: string): Array<unknown>;
  /** Plugin tool-permission policy (desktop or daemon plugin host). */
  getPluginToolPolicy?(serverId: string, toolName: string): unknown;
  /** Plugin runtime supervision port (on-demand starts + tool catalogs). */
  pluginRuntime?: McpPluginRuntimePort;
  /** ACP context for per-agent MCP gating. */
  getSession?(conversationId: string): unknown;
  getAcpAgents?(): Promise<Array<unknown>>;
  getAgentMcpSelections?(agentId: string): Promise<Array<string>>;
  /**
   * In-memory MCP servers supplied by the host. `shared` carries the state
   * that must outlive a single instance when the caller builds a fresh server
   * per request (MCP-over-ACP); a long-lived instance may ignore it.
   */
  getInMemoryServer?(
    name: string,
    args: Array<string>,
    env: Record<string, unknown>,
    shared?: InMemoryServerSharedState,
  ): InMemoryMcpServer | null;
  /** MCP servers map (source of truth, from config). */
  getMcpServers(): Promise<Record<string, MCPServerConfig>>;
}

export interface McpHostPorts {
  paths: McpPathsPort;
  runtime: McpRuntimePort;
  events: McpEventPort;
  proxy: McpProxyPort;
  services: McpHostServices;
}
