import type { IConfigPresenter, MCPServerConfig } from "@argos/shared/presenter";
import { McpClient } from "./mcpClient";
import { ArgosOAuthClientProvider } from "./oauthProvider";
import type { McpHostPorts } from "../host/ports";

const MCP_EVENTS = {
  CLIENT_LIST_UPDATED: "mcp:client-list-updated",
} as const;
const NOTIFICATION_EVENTS = {
  SHOW_ERROR: "notification:show-error",
} as const;

const NPM_REGISTRY_LIST = ["https://registry.npmmirror.com/", "https://registry.npmjs.org/", "https://r.cnpmjs.org/"];

export class ServerManager {
  private clients: Map<string, McpClient> = new Map();
  private serverLastErrors: Map<string, string> = new Map();
  private configPresenter: IConfigPresenter;
  private readonly ports: McpHostPorts;
  private npmRegistry: string | null = null;
  private uvRegistry: string | null = null;

  constructor(configPresenter: IConfigPresenter, ports: McpHostPorts) {
    this.configPresenter = configPresenter;
    this.ports = ports;
    this.loadRegistryFromCache();
  }

  private isPrivacyModeEnabled(): boolean {
    return Boolean(this.configPresenter.getPrivacyModeEnabled());
  }

  private isPluginOwnedServerConfig(config?: Partial<MCPServerConfig> | null): boolean {
    return Boolean(config?.ownerPluginId || (config?.source === "plugin" && config?.sourceId));
  }

  getServerLastError(serverName: string): string | undefined {
    return this.serverLastErrors.get(serverName);
  }

  setServerLastError(serverName: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error || "Unknown error");
    this.serverLastErrors.set(serverName, message);
  }

  clearServerLastError(serverName: string): void {
    this.serverLastErrors.delete(serverName);
  }

  loadRegistryFromCache(): void {
    const effectiveRegistry = this.configPresenter.getEffectiveNpmRegistry?.();
    if (effectiveRegistry) {
      this.npmRegistry = effectiveRegistry;
      if (effectiveRegistry === "https://registry.npmmirror.com/") {
        this.uvRegistry = "http://mirrors.aliyun.com/pypi/simple";
      } else {
        this.uvRegistry = null;
      }
      console.log(`[NPM Registry] Loaded effective registry: ${effectiveRegistry}`);
    } else {
      this.npmRegistry = null;
      this.uvRegistry = null;
      console.log("[NPM Registry] No effective registry, will use default or detect");
    }
  }

  // Test npm registry speed and return best choice
  async testNpmRegistrySpeed(useCache: boolean = true): Promise<string> {
    const customRegistry = this.configPresenter.getCustomNpmRegistry?.();
    if (customRegistry) {
      this.npmRegistry = customRegistry;
      if (customRegistry === "https://registry.npmmirror.com/") {
        this.uvRegistry = "http://mirrors.aliyun.com/pypi/simple";
      } else {
        this.uvRegistry = null;
      }
      console.log(`[NPM Registry] Using custom registry: ${customRegistry}`);
      return customRegistry;
    }
    if (useCache && this.configPresenter.isNpmRegistryCacheValid?.()) {
      const cache = this.configPresenter.getNpmRegistryCache?.();
      if (cache) {
        this.npmRegistry = cache.registry;
        if (cache.registry === "https://registry.npmmirror.com/") {
          this.uvRegistry = "http://mirrors.aliyun.com/pypi/simple";
        } else {
          this.uvRegistry = null;
        }
        console.log(`[NPM Registry] Using cached registry: ${cache.registry}`);
        return cache.registry;
      }
    }

    console.log("[NPM Registry] Testing registry speed...");
    const timeout = 10000;
    const testPackage = "tiny-runtime-injector";

    // Get proxy configuration
    const proxyUrl = this.ports.proxy.getProxyUrl();
    // Bun's fetch accepts `proxy` directly. Node's built-in fetch uses its
    // bundled undici, which rejects an undici 8 ProxyAgent dispatcher, so use
    // undici's own fetch with the ProxyAgent on Node (Electron).
    const proxyOptions: Record<string, unknown> = {};
    let fetchImpl: typeof fetch = fetch;
    let proxyAgent: import("undici").ProxyAgent | undefined;
    if (proxyUrl) {
      if ("Bun" in globalThis) {
        proxyOptions.proxy = proxyUrl;
      } else {
        const undici = await import("undici");
        proxyAgent = new undici.ProxyAgent(proxyUrl);
        proxyOptions.dispatcher = proxyAgent;
        fetchImpl = undici.fetch as unknown as typeof fetch;
      }
    }

    let results: Array<{ registry: string; success: boolean; time: number; isTimeout: boolean }>;
    try {
      results = await Promise.all(
        NPM_REGISTRY_LIST.map(async (registry) => {
          const start = Date.now();
          let success = false;
          let isTimeout = false;
          let time = 0;

          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), timeout);
          try {
            const response = await fetchImpl(`${registry}${testPackage}`, {
              ...proxyOptions,
              signal: controller.signal,
            } as RequestInit);
            await response.body?.cancel();
            success = response.ok;
          } catch (error) {
            isTimeout =
              (error instanceof Error && error.name === "AbortError") ||
              Date.now() - start >= timeout;
          } finally {
            clearTimeout(timeoutId);
            time = Date.now() - start;
          }

          return {
            registry,
            success,
            time,
            isTimeout,
          };
        }),
      );
    } finally {
      await proxyAgent?.close();
    }

    // Filter successful requests and sort by response time
    const successfulResults = results.filter((result) => result.success).sort((a, b) => a.time - b.time);
    console.log("[NPM Registry] Test results:", successfulResults);
    let bestRegistry: string;
    if (successfulResults.length === 0) {
      console.log("[NPM Registry] All tests failed, using default registry");
      bestRegistry = NPM_REGISTRY_LIST[0];
    } else {
      bestRegistry = successfulResults[0].registry;
      console.log(`[NPM Registry] Best registry: ${bestRegistry} (${successfulResults[0].time}ms)`);
    }
    this.npmRegistry = bestRegistry;
    if (bestRegistry === "https://registry.npmmirror.com/") {
      this.uvRegistry = "http://mirrors.aliyun.com/pypi/simple";
    } else {
      this.uvRegistry = null;
    }

    if (this.configPresenter.setNpmRegistryCache) {
      this.configPresenter.setNpmRegistryCache({
        registry: bestRegistry,
        lastChecked: Date.now(),
        isAutoDetect: true,
      });
    }
    return bestRegistry;
  }

  // Get npm registry
  getNpmRegistry(): string | null {
    return this.npmRegistry;
  }

  async refreshNpmRegistry(): Promise<string> {
    console.log("[NPM Registry] Manual refresh triggered");
    return await this.testNpmRegistrySpeed(false); // Don't use cache
  }

  async updateNpmRegistryInBackground(): Promise<void> {
    try {
      if (this.isPrivacyModeEnabled()) {
        console.log("[NPM Registry] Privacy mode enabled, skipping background update");
        return;
      }

      // Check if update is needed
      if (this.configPresenter.isNpmRegistryCacheValid?.()) {
        console.log("[NPM Registry] Cache is still valid, skipping background update");
        return;
      }
      console.log("[NPM Registry] Starting background registry update");
      await this.testNpmRegistrySpeed(false);
      console.log("[NPM Registry] Background registry update completed");
    } catch (error) {
      console.error("[NPM Registry] Background update failed:", error);
    }
  }

  // Get uv registry
  getUvRegistry(): string | null {
    return this.uvRegistry;
  }

  // Get running clients
  async getRunningClients(): Promise<McpClient[]> {
    const clients: McpClient[] = [];
    for (const [name, client] of this.clients.entries()) {
      if (this.isServerRunning(name)) {
        clients.push(client);
      }
    }
    return clients;
  }

  /**
   * Reconnects clients that are still registered (never stopped) but lost
   * their connection, e.g. after a session error cleared the transport.
   * Returns true when at least one came back.
   *
   * With `waitMs`, stops waiting after that long; slower reconnects finish in
   * the background and announce themselves via the server-status event.
   */
  async reconnectDroppedClients(options?: { waitMs?: number; signal?: AbortSignal }): Promise<boolean> {
    const dropped = [...this.clients.entries()].filter(([name]) => !this.isServerRunning(name));
    if (dropped.length === 0) return false;
    const attempts = dropped.map(([name, client]) =>
      client.connect().then(
        () => true,
        (error: unknown) => {
          console.warn(`[MCP] Reconnecting ${name} failed:`, error);
          return false;
        },
      ),
    );
    const all = Promise.all(attempts).then((results) => results.some(Boolean));
    const signal = options?.signal;
    if (options?.waitMs === undefined && !signal) return await all;
    if (signal?.aborted) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const stop = new Promise<boolean>((resolve) => {
      if (options?.waitMs !== undefined) timer = setTimeout(() => resolve(false), options.waitMs);
      onAbort = () => resolve(false);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([all, stop]);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  }

  async startServer(name: string, configOverride?: Partial<MCPServerConfig>): Promise<void> {
    // If server is already running, no need to start again
    if (this.clients.has(name)) {
      if (this.isServerRunning(name)) {
        console.info(`MCP server ${name} is already running`);
      } else {
        console.info(`MCP server ${name} is starting...`);
      }
      return;
    }

    const servers = await this.configPresenter.getMcpServers();
    const serverConfig = servers[name];

    if (!serverConfig) {
      throw new Error(`MCP server ${name} not found`);
    }

    const effectiveConfig: MCPServerConfig = configOverride
      ? { ...serverConfig, ...configOverride }
      : serverConfig;

    try {
      console.info(`Starting MCP server ${name}...`);
      const npmRegistry = effectiveConfig.customNpmRegistry || this.npmRegistry;
      // Create and save client instance, passing npm registry
      const client = new McpClient(
        name,
        effectiveConfig as unknown as Record<string, unknown>,
        this.ports,
        npmRegistry,
        this.uvRegistry,
      );
      this.clients.set(name, client);

      // Connect to server, this will start the service
      await client.connect();
      this.clearServerLastError(name);
    } catch (error) {
      console.error(`Failed to start MCP server ${name}:`, error);

      // Remove client reference
      this.clients.delete(name);
      this.setServerLastError(name, error);

      if (!this.isPluginOwnedServerConfig(serverConfig)) {
        // Send global error notification only for normal MCP servers.
        this.sendMcpConnectionError(name, error);
      }

      throw error;
    } finally {
      this.ports.events.broadcast(MCP_EVENTS.CLIENT_LIST_UPDATED, undefined);
    }
  }

  private sendMcpConnectionError(serverName: string, error: unknown): void {
    try {
      const errorMsg = error instanceof Error ? error.message : "Unknown error";
      const formattedMessage = `${serverName}: ${errorMsg}`;

      this.ports.events.broadcastError(NOTIFICATION_EVENTS.SHOW_ERROR, {
        title: "MCP Connection Error",
        message: formattedMessage,
        id: `mcp-error-${serverName}-${Date.now()}`,
        type: "error",
      });
    } catch (notifyError) {
      console.error("Failed to send MCP error notification:", notifyError);
    }
  }

  async stopServer(name: string): Promise<void> {
    const client = this.clients.get(name);

    if (!client) {
      return;
    }

    try {
      // Disconnect, this will stop the service
      await client.disconnect();

      // Remove from client list
      this.clients.delete(name);
      this.clearServerLastError(name);

      console.info(`MCP server ${name} has been stopped`);
      this.ports.events.broadcast(MCP_EVENTS.CLIENT_LIST_UPDATED, undefined);
    } catch (error) {
      console.error(`Failed to stop MCP server ${name}:`, error);
      throw error;
    }
  }

  /** Stops every registered server (daemon shutdown); stdio servers would otherwise outlive the daemon. */
  async stopAllServers(): Promise<void> {
    await Promise.allSettled(Array.from(this.clients.keys()).map((name) => this.stopServer(name)));
  }

  isServerRunning(name: string): boolean {
    const client = this.clients.get(name);
    if (!client) {
      return false;
    }
    return client.isServerRunning();
  }

  /** Best-effort OAuth sign-out for a server (invalidates stored credentials). */
  async invalidateCredentials(name: string, scope?: "all" | "client" | "tokens" | "verifier" | "state" | "discovery"): Promise<void> {
    const client = this.clients.get(name);
    if (client) {
      await client.invalidateCredentials(scope);
      return;
    }
    // Stopped or failed servers have no client, but their credentials are
    // persisted per server name: clear them from storage directly.
    await new ArgosOAuthClientProvider({ serverName: name, services: this.ports.services }).invalidateCredentials(
      scope,
    );
  }

  /**
   * Get client instance
   */
  getClient(name: string): McpClient | undefined {
    return this.clients.get(name);
  }
}
