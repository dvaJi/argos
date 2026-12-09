import type { McpHostPorts } from "../host/ports";
import type { CompleteRequest } from "@modelcontextprotocol/client";

const MCP_EVENTS = {
  CLIENT_LIST_UPDATED: "mcp:client-list-updated",
  CONFIG_CHANGED: "mcp:config-changed",
  SERVER_STATUS_CHANGED: "mcp:server-status-changed",
  TOOL_CALL_RESULT: "mcp:tool-call-result",
} as const;
/** How long a tool-list rebuild waits for dropped servers to reconnect. */
const RECONNECT_ON_REBUILD_MS = 3000;
/** How long a call to a missing tool waits for dropped servers to reconnect. */
const RECONNECT_ON_MISS_MS = 10_000;
const NOTIFICATION_EVENTS = {
  SHOW_ERROR: "notification:show-error",
} as const;
import type {
  MCPToolCall,
  MCPToolDefinition,
  MCPToolResponse,
  MCPContentItem,
  MCPTextContent,
  IConfigPresenter,
  Resource,
  Tool,
} from "@argos/shared/presenter";
import type { AgentToolAccessContext } from "@argos/shared/types/presenters/tool.presenter";
import { CUA_PLUGIN_ID } from "@argos/shared/types/plugin";
import {
  appendCuaResultProjections,
  normalizeCuaToolArguments,
  validateCuaSnapshotTargetArguments,
  type PluginOwnedServerRegistration,
  type PluginToolCatalogTool,
} from "@argos/backend-core";
import { ServerManager } from "./serverManager";
import { McpClient } from "./mcpClient";
import { jsonrepair } from "jsonrepair";

type PluginOwnedServerConfig = {
  ownerPluginId?: unknown;
  source?: unknown;
  sourceId?: unknown;
};

/** Display-only tool metadata (title, behaviour hints) kept beside the model-facing `function`. */
export function toolDisplayMetadata(tool: Tool): Pick<MCPToolDefinition, "title" | "annotations"> {
  const title = tool.title?.trim() || tool.annotations?.title?.trim() || undefined;
  const hints = tool.annotations;
  const annotations = hints
    ? {
        title: hints.title,
        readOnlyHint: hints.readOnlyHint,
        destructiveHint: hints.destructiveHint,
        idempotentHint: hints.idempotentHint,
        openWorldHint: hints.openWorldHint,
      }
    : undefined;
  return { title, annotations };
}

export class ToolManager {
  private configPresenter: IConfigPresenter;
  private serverManager: ServerManager;
  private readonly ports: McpHostPorts;
  private unsubClientList?: () => void;
  private unsubConfig?: () => void;
  private unsubServerStatus?: () => void;
  private cachedToolDefinitions: MCPToolDefinition[] | null = null;
  private toolNameToTargetMap: Map<string, { client: McpClient; originalName: string }> | null = null;
  /** Bumped on every invalidation; a rebuild that raced one is not cached. */
  private cacheGeneration = 0;
  private catalogToolTargets: Map<string, { serverName: string; tool: PluginToolCatalogTool }> | null = null;
  // Session-scoped permission cache: conversationId -> Set of "serverName:permissionType"
  private sessionPermissions = new Map<string, Set<string>>();
  /** `server::tool` keys of tools whose annotations declare them destructive. */
  private destructiveTools = new Set<string>();

  constructor(configPresenter: IConfigPresenter, serverManager: ServerManager, ports: McpHostPorts) {
    this.configPresenter = configPresenter;
    this.serverManager = serverManager;
    this.ports = ports;
    this.unsubClientList = ports.events.subscribe(MCP_EVENTS.CLIENT_LIST_UPDATED, this.handleServerListUpdate);
    this.unsubConfig = ports.events.subscribe(MCP_EVENTS.CONFIG_CHANGED, this.handleConfigChange);
    // A client that drops and reconnects keeps its slot in ServerManager, so
    // no client-list event fires; its connect/disconnect status must refresh
    // the target map too.
    this.unsubServerStatus = ports.events.subscribe(MCP_EVENTS.SERVER_STATUS_CHANGED, this.handleServerListUpdate);
  }

  /**
   * Resolves a tool's target, recovering from a stale map: if the tool is
   * missing (its server dropped while the map was rebuilt), reconnect dropped
   * clients, rebuild, and look again.
   */
  private async resolveToolTarget(
    finalName: string,
    accessContext?: AgentToolAccessContext,
    signal?: AbortSignal,
  ): Promise<{ client: McpClient; originalName: string } | undefined> {
    await this.getAllToolDefinitions(undefined, accessContext);
    const found = this.toolNameToTargetMap?.get(finalName);
    if (found || this.catalogToolTargets?.has(finalName)) return found;
    // Bounded and abortable: STOP must not sit behind an unrelated server's
    // slow reconnect or browser login.
    const reconnected = await this.serverManager.reconnectDroppedClients({ waitMs: RECONNECT_ON_MISS_MS, signal });
    if (!reconnected || signal?.aborted) return undefined;
    this.handleServerListUpdate();
    await this.getAllToolDefinitions(undefined, accessContext);
    return this.toolNameToTargetMap?.get(finalName);
  }

  private handleServerListUpdate = (): void => {
    console.info("MCP client list updated, clearing tool definitions cache and target map.");
    this.cacheGeneration += 1;
    this.cachedToolDefinitions = null;
    this.toolNameToTargetMap = null;
    this.catalogToolTargets = null;
  };

  private handleConfigChange = (): void => {
    console.info("MCP configuration changed, clearing cached data.");
    this.cacheGeneration += 1;
    this.cachedToolDefinitions = null;
    this.toolNameToTargetMap = null;
    this.catalogToolTargets = null;
  };

  private isPluginOwnedClient(client: McpClient): boolean {
    const serverConfig = client.serverConfig as {
      ownerPluginId?: unknown;
      source?: unknown;
      sourceId?: unknown;
    };
    return Boolean(serverConfig.ownerPluginId || (serverConfig.source === "plugin" && serverConfig.sourceId));
  }

  private isPluginOwnedServerConfig(config?: PluginOwnedServerConfig | null): boolean {
    return Boolean(config?.ownerPluginId || (config?.source === "plugin" && config?.sourceId));
  }

  private normalizeAllowlist(values?: string[]): Set<string> | null {
    if (!Array.isArray(values)) {
      return null;
    }
    return new Set(
      values
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter((value) => value.length > 0),
    );
  }

  private async isServerAllowedByContext(serverName: string, accessContext?: AgentToolAccessContext): Promise<boolean> {
    const serverAllowlist = this.normalizeAllowlist(accessContext?.enabledMcpServerIds);
    const pluginAllowlist = this.normalizeAllowlist(accessContext?.enabledPluginIds);

    if (!serverAllowlist && !pluginAllowlist) {
      return true;
    }

    const serverAllowed = serverAllowlist ? serverAllowlist.has(serverName) : false;
    if (serverAllowed) {
      return true;
    }

    if (!pluginAllowlist) {
      return false;
    }

    const servers = await this.configPresenter.getMcpServers();
    const serverConfig = servers[serverName];
    if (!this.isPluginOwnedServerConfig(serverConfig)) {
      return false;
    }

    const ownerPluginId =
      typeof serverConfig?.ownerPluginId === "string"
        ? serverConfig.ownerPluginId.trim()
        : typeof serverConfig?.sourceId === "string" && serverConfig.source === "plugin"
          ? serverConfig.sourceId.trim()
          : "";
    return ownerPluginId.length > 0 && pluginAllowlist.has(ownerPluginId);
  }

  private async filterToolDefinitionsByContext(
    toolDefinitions: MCPToolDefinition[],
    accessContext?: AgentToolAccessContext,
  ): Promise<MCPToolDefinition[]> {
    if (!accessContext) {
      return toolDefinitions;
    }

    const hasServerAllowlist = Array.isArray(accessContext.enabledMcpServerIds);
    const hasPluginAllowlist = Array.isArray(accessContext.enabledPluginIds);
    if (!hasServerAllowlist && !hasPluginAllowlist) {
      return toolDefinitions;
    }

    const filtered: MCPToolDefinition[] = [];
    for (const tool of toolDefinitions) {
      if (await this.isServerAllowedByContext(tool.server.name, accessContext)) {
        filtered.push(tool);
      }
    }
    return filtered;
  }

  private async filterToolDefinitions(
    toolDefinitions: MCPToolDefinition[],
    enabledTools?: string[],
    accessContext?: AgentToolAccessContext,
  ): Promise<MCPToolDefinition[]> {
    const enabledSet = enabledTools?.length ? new Set(enabledTools) : null;
    const byContext = await this.filterToolDefinitionsByContext(toolDefinitions, accessContext);

    if (!enabledSet) {
      return byContext;
    }

    return byContext.filter((toolDef) => {
      const finalName = toolDef.function.name;
      const originalName = this.toolNameToTargetMap?.get(finalName)?.originalName || finalName;
      return enabledSet.has(finalName) || enabledSet.has(originalName);
    });
  }

  public async getRunningClients(): Promise<McpClient[]> {
    return this.serverManager.getRunningClients();
  }
  private appendCatalogToolDefinitions(
    results: MCPToolDefinition[],
    toolNameToServerMap: Map<string, string>,
  ): void {
    const pluginRuntime = this.ports.services.pluginRuntime;
    if (!pluginRuntime) {
      this.catalogToolTargets = new Map();
      return;
    }

    if (!this.catalogToolTargets) {
      this.catalogToolTargets = new Map();
    } else {
      this.catalogToolTargets.clear();
    }

    const catalogRegistrations: PluginOwnedServerRegistration[] = pluginRuntime.getAvailableToolCatalogs();
    for (const registration of catalogRegistrations) {
      const catalog = registration.toolCatalog;
      if (!catalog) {
        continue;
      }
      const renamesForThisServer = new Set<string>();
      for (const tool of catalog.tools) {
        const existingServer = toolNameToServerMap.get(tool.name);
        if (existingServer && existingServer !== registration.serverName) {
          renamesForThisServer.add(tool.name);
          toolNameToServerMap.set(tool.name, existingServer);
        } else if (!existingServer) {
          toolNameToServerMap.set(tool.name, registration.serverName);
        }
      }

      for (const tool of catalog.tools) {
        if (this.ports.services.getPluginToolPolicy?.(registration.serverName, tool.name) === "deny") {
          continue;
        }

        const originalName = tool.name;
        let finalName = originalName;
        let finalDescription = tool.description;
        if (renamesForThisServer.has(originalName)) {
          finalName = `${registration.serverName}_${originalName}`;
          finalDescription = `[${registration.serverName}] ${tool.description}`;
        }

        const namePattern = /^[a-zA-Z0-9_-]+$/;
        if (!namePattern.test(finalName)) {
          continue;
        }

        // The plugin tool catalog is deep-frozen for integrity; copy each
        // property instead of mutating the shared nested objects.
        const properties = (tool.inputSchema.properties || {}) as Record<string, { description?: string }>;
        const toolProperties: Record<string, { description?: string }> = {};
        for (const [key, property] of Object.entries(properties)) {
          toolProperties[key] = { description: `Params of ${key}`, ...property };
        }

        results.push({
          type: "function",
          function: {
            name: finalName,
            description: finalDescription,
            parameters: {
              type: "object",
              properties: toolProperties,
              required: Array.isArray(tool.inputSchema.required) ? tool.inputSchema.required : [],
            },
          },
          server: {
            name: registration.serverName,
            icons: "plugin",
            description: registration.displayName ?? registration.serverName,
          },
        });

        this.catalogToolTargets.set(finalName, {
          serverName: registration.serverName,
          tool: {
            name: originalName,
            description: tool.description,
            inputSchema: tool.inputSchema as Record<string, unknown>,
            annotations: tool.annotations,
          },
        });
      }
    }
  }

  // Get all tool definitions
  public async getAllToolDefinitions(
    enabledTools?: string[],
    accessContext?: AgentToolAccessContext,
  ): Promise<MCPToolDefinition[]> {
    if (this.cachedToolDefinitions !== null) {
      return await this.filterToolDefinitions(this.cachedToolDefinitions, enabledTools, accessContext);
    }

    console.info("Fetching/refreshing tool definitions and target map...");
    // A server that dropped (e.g. its process restarted) stays registered but
    // is not "running"; give it a short chance to come back so this rebuild
    // (often a new agent turn) does not silently lose its tools.
    await this.serverManager.reconnectDroppedClients?.({ waitMs: RECONNECT_ON_REBUILD_MS });
    // Status events from background reconnects may invalidate the cache while
    // this rebuild awaits; build into a local map and publish it together
    // with the definitions, caching them only if nothing changed meanwhile.
    const generation = this.cacheGeneration;
    const clients = await this.serverManager.getRunningClients();
    const results: MCPToolDefinition[] = [];
    const targetMap = new Map<string, { client: McpClient; originalName: string }>();

    if (!clients || clients.length === 0) {
      console.warn("No running MCP clients found.");
      const catalogOnlyResults: MCPToolDefinition[] = [];
      const catalogOnlyServerMap = new Map<string, string>();
      this.toolNameToTargetMap = targetMap;
      this.appendCatalogToolDefinitions(catalogOnlyResults, catalogOnlyServerMap);
      this.cachedToolDefinitions = generation === this.cacheGeneration ? catalogOnlyResults : null;
      return await this.filterToolDefinitions(catalogOnlyResults, enabledTools, accessContext);
    }

    const toolNameToServerMap: Map<string, string> = new Map();
    const toolsToRename: Map<string, Set<string>> = new Map();

    // Pass 1: Detect conflicts
    for (const client of clients) {
      try {
        const clientTools = await client.listTools();
        this.serverManager.clearServerLastError(client.serverName);
        if (!clientTools) continue;

        const currentServerRenames: Set<string> = toolsToRename.get(client.serverName) || new Set();

        for (const tool of clientTools) {
          if (toolNameToServerMap.has(tool.name)) {
            const originalServerName = toolNameToServerMap.get(tool.name)!;
            if (originalServerName !== client.serverName) {
              console.warn(
                `Conflict detected for tool '${tool.name}' between server '${originalServerName}' and '${client.serverName}'. Marking for rename.`,
              );
              // Mark original tool for rename
              const originalServerRenames = toolsToRename.get(originalServerName) || new Set();
              originalServerRenames.add(tool.name);
              toolsToRename.set(originalServerName, originalServerRenames);
              // Mark current tool for rename
              currentServerRenames.add(tool.name);
            }
          } else {
            toolNameToServerMap.set(tool.name, client.serverName);
          }
        }
        if (currentServerRenames.size > 0) {
          toolsToRename.set(client.serverName, currentServerRenames);
        }
      } catch (error: unknown) {
        // Log error and notify, but continue conflict detection with other clients
        const errorMessage = error instanceof Error ? error.message : String(error);
        const serverName = client.serverName || "Unknown server";
        console.error(`Pass 1 Error: Failed to get tool list from server '${serverName}':`, errorMessage);
        this.serverManager.setServerLastError(serverName, errorMessage);
        if (!this.isPluginOwnedClient(client)) {
          // Send notification for normal MCP servers. Plugin-owned MCP errors are shown in
          // plugin status surfaces instead of global toasts.
          const formattedMessage = `Unable to retrieve tool list from server '${serverName}': ${errorMessage}`;
          this.ports.events.broadcastError(NOTIFICATION_EVENTS.SHOW_ERROR, {
            title: "Failed to Get Tool Definitions",
            message: formattedMessage,
            id: `mcp-error-pass1-${serverName}-${Date.now()}`,
            type: "error",
          });
        }
        continue; // Continue to next client
      }
    }

    // Pass 2: Build results with renaming AND populate the target map
    for (const client of clients) {
      try {
        const clientTools = await client.listTools();
        this.serverManager.clearServerLastError(client.serverName);
        if (!clientTools) continue;

        const renamesForThisServer = toolsToRename.get(client.serverName) || new Set();

        for (const tool of clientTools) {
          let finalName = tool.name;
          let finalDescription = tool.description;
          const originalName = tool.name;

          if (renamesForThisServer.has(originalName)) {
            finalName = `${client.serverName}_${originalName}`;
            finalDescription = `[${client.serverName}] ${tool.description}`;
          }

          // Validate the final name against the allowed pattern
          const namePattern = /^[a-zA-Z0-9_-]+$/;
          if (!namePattern.test(finalName)) {
            console.error(
              `Generated tool name '${finalName}' is invalid. Skipping tool '${originalName}' from server '${client.serverName}'. Please ensure the tool name matches the allowed pattern: /^[a-zA-Z0-9_-]+$/`,
            );
            continue; // Skip adding this tool
          }

          const properties = (tool.inputSchema.properties || {}) as Record<string, { description?: string }>;
          const toolProperties: Record<string, { description?: string }> = { ...properties };
          for (const key in toolProperties) {
            if (!toolProperties[key].description) {
              toolProperties[key].description = "Params of " + key;
            }
          }

          results.push({
            type: "function",
            function: {
              name: finalName,
              description: finalDescription,
              parameters: {
                type: "object",
                properties: toolProperties,
                required: Array.isArray(tool.inputSchema.required) ? tool.inputSchema.required : [],
              },
            },
            server: {
              name: client.serverName,
              icons: client.serverConfig.icons as string,
              description: client.serverConfig.descriptions as string,
            },
            ...toolDisplayMetadata(tool),
          });

          // Populate the target map
          targetMap.set(finalName, { client: client, originalName: originalName });
          this.rememberToolHints(client.serverName, originalName, tool.annotations);
        }
      } catch (error: unknown) {
        // Log error but continue building results from other clients
        const errorMessage = error instanceof Error ? error.message : String(error);
        const serverName = client.serverName || "Unknown server";
        console.error(`Pass 2 Error: Error processing tools from server '${serverName}':`, errorMessage);
        this.serverManager.setServerLastError(serverName, errorMessage);
        // Maybe skip adding tools from this client if listTools fails here again,
        // though it succeeded in Pass 1. Or rely on the notification from Pass 1.
        continue; // Continue to next client
      }
    }

    // Publish the map and definitions together; cache only if still current.
    this.toolNameToTargetMap = targetMap;
    this.appendCatalogToolDefinitions(results, toolNameToServerMap);
    this.cachedToolDefinitions = generation === this.cacheGeneration ? results : null;
    console.info(`Cached ${results.length} final tool definitions and populated target map.`);

    return await this.filterToolDefinitions(results, enabledTools, accessContext);
  }

  private rememberToolHints(serverName: string, toolName: string, annotations: Tool["annotations"]): void {
    const key = `${serverName}::${toolName}`;
    if (annotations?.destructiveHint === true && annotations.readOnlyHint !== true) {
      this.destructiveTools.add(key);
    } else {
      this.destructiveTools.delete(key);
    }
  }

  // New method to determine permission type
  private determinePermissionType(toolName: string, serverName?: string): "read" | "write" | "all" {
    // Annotations are untrusted hints, so they may only make a tool stricter:
    // a tool the server marks destructive never passes as a "read" by name.
    if (serverName && this.destructiveTools.has(`${serverName}::${toolName}`)) {
      return "write";
    }
    const lowerToolName = toolName.toLowerCase();

    // Read operations
    if (
      lowerToolName.includes("read") ||
      lowerToolName.includes("list") ||
      lowerToolName.includes("get") ||
      lowerToolName.includes("show") ||
      lowerToolName.includes("view") ||
      lowerToolName.includes("fetch") ||
      lowerToolName.includes("search") ||
      lowerToolName.includes("find") ||
      lowerToolName.includes("query") ||
      lowerToolName.includes("tree")
    ) {
      return "read";
    }

    // Write operations
    if (
      lowerToolName.includes("write") ||
      lowerToolName.includes("create") ||
      lowerToolName.includes("update") ||
      lowerToolName.includes("delete") ||
      lowerToolName.includes("modify") ||
      lowerToolName.includes("edit") ||
      lowerToolName.includes("remove") ||
      lowerToolName.includes("add") ||
      lowerToolName.includes("insert") ||
      lowerToolName.includes("save") ||
      lowerToolName.includes("execute") ||
      lowerToolName.includes("run") ||
      lowerToolName.includes("call") ||
      lowerToolName.includes("move") ||
      lowerToolName.includes("copy") ||
      lowerToolName.includes("mkdir") ||
      lowerToolName.includes("rmdir")
    ) {
      return "write";
    }

    // Default to write for safety (unknown operations require higher permissions)
    return "write";
  }

  private async resolveAcpSessionContext(conversationId?: string): Promise<{
    agentId: string;
    providerId: string;
    projectDir: string | null;
  } | null> {
    const sessionId = conversationId?.trim();
    if (!sessionId) {
      return null;
    }

    try {
      const session = (await this.ports.services.getSession?.(sessionId)) as {
        agentId?: string;
        providerId?: string;
        projectDir?: string;
      } | null | undefined;
      const agentId = session?.agentId?.trim();
      const providerId = session?.providerId?.trim();
      if (session && providerId === "acp" && agentId) {
        return {
          agentId,
          providerId,
          projectDir: session.projectDir?.trim() || null,
        };
      }

      return null;
    } catch (error) {
      console.warn("[ToolManager] Failed to resolve new session MCP context:", error);
      return null;
    }
  }

  // Check tool call permission
  private checkToolPermission(
    originalToolName: string,
    serverName: string,
    autoApprove: string[],
    conversationId?: string,
  ): boolean {
    console.log(
      `[ToolManager] Checking permissions for tool '${originalToolName}' on server '${serverName}' with autoApprove:`,
      autoApprove,
      `conversationId: ${conversationId}`,
    );

    const permissionType = this.determinePermissionType(originalToolName, serverName);
    console.log(`[ToolManager] Tool '${originalToolName}' requires '${permissionType}' permission`);

    // 1. First check session-level in-memory permission (auto-executed for current session)
    if (conversationId && this.checkSessionPermission(conversationId, serverName, permissionType)) {
      console.log(
        `[ToolManager] Permission granted via session cache: server '${serverName}' has '${permissionType}' permission`,
      );
      return true;
    }

    // 2. Plugin-owned exact policies override persisted server auto-approve settings.
    const pluginPolicy = this.ports.services.getPluginToolPolicy?.(serverName, originalToolName) as
      | string
      | undefined;
    if (pluginPolicy === "allow") {
      console.log(`[ToolManager] Permission granted by plugin tool policy: ${serverName}.${originalToolName}`);
      return true;
    }
    if (pluginPolicy === "ask" || pluginPolicy === "deny") {
      console.log(
        `[ToolManager] Permission blocked by plugin tool policy '${pluginPolicy}': ${serverName}.${originalToolName}`,
      );
      return false;
    }

    // 3. Check persisted 'all' permission
    if (autoApprove.includes("all")) {
      console.log(`[ToolManager] Permission granted: server '${serverName}' has 'all' permissions`);
      return true;
    }

    // 4. Check persisted specific permission type
    if (autoApprove.includes(permissionType)) {
      console.log(`[ToolManager] Permission granted: server '${serverName}' has '${permissionType}' permission`);
      return true;
    }

    console.log(`[ToolManager] Permission required for tool '${originalToolName}' on server '${serverName}'.`);
    return false;
  }

  /**
   * Pre-check tool permissions without executing the tool
   * Returns permission requirement info if permission is needed, null if already has permission
   */
  async preCheckToolPermission(
    toolCall: MCPToolCall,
    options?: { accessContext?: AgentToolAccessContext },
  ): Promise<{
    needsPermission: true;
    toolName: string;
    serverName: string;
    permissionType: "read" | "write" | "all" | "command";
    description: string;
    command?: string;
    commandSignature?: string;
    commandInfo?: {
      command: string;
      riskLevel: "low" | "medium" | "high" | "critical";
      suggestion: string;
      signature?: string;
      baseCommand?: string;
    };
  } | null> {
    const finalName = toolCall.function.name;

    // Ensure definitions and map are loaded/cached
    const targetInfo = await this.resolveToolTarget(finalName, options?.accessContext);

    const catalogTarget = targetInfo ? undefined : this.catalogToolTargets?.get(finalName);

    if (!targetInfo && !catalogTarget) {
      console.error(`[ToolManager] Tool '${finalName}' not found for permission check.`);
      return null;
    }

    const originalName = targetInfo?.originalName ?? catalogTarget?.tool.name ?? finalName;
    const toolServerName = targetInfo?.client.serverName ?? catalogTarget?.serverName ?? "";

    if (!(await this.isServerAllowedByContext(toolServerName, options?.accessContext))) {
      return null;
    }

    // Get server config to check auto-approve settings
    const servers = await this.configPresenter.getMcpServers();
    const serverConfig = servers[toolServerName];
    const autoApprove = serverConfig?.autoApprove || [];
    const pluginPolicy = this.ports.services.getPluginToolPolicy?.(toolServerName, originalName) as
      | string
      | undefined;

    if (pluginPolicy === "deny") {
      return null;
    }

    // Check permission using existing logic
    const hasPermission = this.checkToolPermission(originalName, toolServerName, autoApprove, toolCall.conversationId);

    if (hasPermission) {
      return null; // Already has permission
    }

    const permissionType = this.determinePermissionType(originalName, toolServerName);
    return {
      needsPermission: true,
      toolName: originalName,
      serverName: toolServerName,
      permissionType,
      description: `Allow ${originalName} to perform ${permissionType} operations on ${toolServerName}?`,
    };
  }

  async callTool(
    toolCall: MCPToolCall,
    options?: { accessContext?: AgentToolAccessContext; signal?: AbortSignal },
  ): Promise<MCPToolResponse> {
    try {
      const finalName = toolCall.function.name;
      const argsString = toolCall.function.arguments;

      console.log(`[ToolManager] Calling tool:`, {
        requestedName: finalName,
        originalName: finalName,
        serverName: toolCall.server?.name || "unknown",
        rawArguments: argsString,
      });

      // Ensure definitions and map are loaded/cached
      let targetInfo = await this.resolveToolTarget(finalName, options?.accessContext, options?.signal);

      if (!targetInfo) {
        const catalogTarget = this.catalogToolTargets?.get(finalName);
        const pluginRuntime = catalogTarget ? this.ports.services.pluginRuntime : undefined;
        if (catalogTarget && pluginRuntime) {
          try {
            await pluginRuntime.ensureRunning(catalogTarget.serverName, "tool");
          } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            return {
              toolCallId: toolCall.id,
              content: `Error: Plugin runtime for tool '${finalName}' could not be started: ${errorMessage}`,
              isError: true,
            };
          }
          await this.getAllToolDefinitions(undefined, options?.accessContext);
          targetInfo = this.toolNameToTargetMap?.get(finalName);
        }
      }

      if (!targetInfo) {
        console.error(`Tool '${finalName}' not found in the target map.`);
        return {
          toolCallId: toolCall.id,
          content: `Error: Tool '${finalName}' not found or server not running.`,
          isError: true,
        };
      }

      const { client: targetClient, originalName } = targetInfo;
      const toolServerName = targetClient.serverName;
      if (!(await this.isServerAllowedByContext(toolServerName, options?.accessContext))) {
        return {
          toolCallId: toolCall.id,
          content: `Error: MCP server '${toolServerName}' is not allowed for this agent.`,
          isError: true,
        };
      }
      const hintedProviderId = toolCall.providerId?.trim();
      const shouldResolveAcpContext =
        Boolean(toolCall.conversationId) && (!hintedProviderId || hintedProviderId === "acp");

      // ACP agent-level MCP access control resolves from session context, not global chat mode.
      if (shouldResolveAcpContext && toolCall.conversationId) {
        try {
          const acpContext = await this.resolveAcpSessionContext(toolCall.conversationId);
          if (acpContext?.providerId === "acp" && acpContext.agentId) {
            const acpAgents = await this.configPresenter.getAcpAgents();
            if (acpAgents.some((item) => item.id === acpContext.agentId)) {
              const selections = await this.configPresenter.getAgentMcpSelections(acpContext.agentId);
              if (!selections?.length || !selections.includes(toolServerName)) {
                return {
                  toolCallId: toolCall.id,
                  content: `MCP server '${toolServerName}' is not allowed for ACP agent '${acpContext.agentId}'. Configure MCP access in ACP settings.`,
                  isError: true,
                };
              }
            }
          }
        } catch (error) {
          console.warn("[ToolManager] Failed to resolve ACP agent context for MCP access control:", error);
        }
      }

      // Log the call details including original name
      console.info("[MCP] ToolManager calling tool", {
        requestedName: finalName,
        originalName: originalName,
        serverName: toolServerName,
        rawArguments: argsString,
      });

      // Parse arguments
      let args: Record<string, unknown> | null = null;
      try {
        args = JSON.parse(argsString);
      } catch (error: unknown) {
        console.warn(
          "Error parsing tool call arguments with JSON.parse, trying jsonrepair:",
          error instanceof Error ? error.message : String(error),
        );
        try {
          args = JSON.parse(jsonrepair(argsString));
        } catch (e: unknown) {
          console.error("Error parsing tool call arguments even after jsonrepair:", argsString, e);
          // Decide how to handle: return error or proceed with empty args?
          // Let's proceed with empty args for now, mirroring previous behavior.
          args = {};
        }
      }

      const isCuaOwnedServer = targetClient.serverConfig?.ownerPluginId === CUA_PLUGIN_ID;
      if (isCuaOwnedServer) {
        args = normalizeCuaToolArguments(originalName, args ?? {});
        const snapshotError = validateCuaSnapshotTargetArguments(originalName, args);
        if (snapshotError) {
          return {
            toolCallId: toolCall.id,
            content: `Error: ${snapshotError}`,
            isError: true,
          };
        }
        if (originalName === "launch_app" && process.platform === "win32") {
          const prepared = await this.prepareCuaWindowsLaunchArgs(targetClient, args);
          if (!prepared.ok) {
            return {
              toolCallId: toolCall.id,
              content: `Error: ${prepared.error}`,
              isError: true,
            };
          }
          args = prepared.args;
        }
      }

      // Get server configuration
      const servers = await this.configPresenter.getMcpServers();
      const serverConfig = servers[toolServerName];
      if (!serverConfig) {
        console.error(`Configuration for server '${toolServerName}' not found.`);
        return {
          toolCallId: toolCall.id,
          content: `Error: Configuration missing for server '${toolServerName}'.`,
          isError: true,
        };
      }
      const autoApprove = serverConfig?.autoApprove || [];
      const pluginPolicy = this.ports.services.getPluginToolPolicy?.(toolServerName, originalName) as
      | string
      | undefined;
      if (pluginPolicy === "deny") {
        return {
          toolCallId: toolCall.id,
          content: `Tool '${originalName}' on server '${toolServerName}' is blocked by plugin policy.`,
          isError: true,
        };
      }
      console.log(
        `Checking permissions for tool '${originalName}' on server '${toolServerName}' with autoApprove:`,
        autoApprove,
      );
      // Use originalName and toolServerName for permission check, pass conversationId for session cache
      const hasPermission = this.checkToolPermission(
        originalName,
        toolServerName,
        autoApprove,
        toolCall.conversationId,
      );

      if (!hasPermission) {
        console.warn(`Permission required for tool '${originalName}' on server '${toolServerName}'.`);

        const permissionType = this.determinePermissionType(originalName, toolServerName);

        // Return permission request instead of error
        return {
          toolCallId: toolCall.id,
          content: `components.messageBlockPermissionRequest.description.${permissionType}`,
          isError: false,
          requiresPermission: true,
          permissionRequest: {
            toolName: originalName,
            serverName: toolServerName,
            permissionType,
            conversationId: toolCall.conversationId,
            description: `Allow ${originalName} to perform ${permissionType} operations on ${toolServerName}?`,
          },
        };
      }

      // Call the tool on the target client using the ORIGINAL name. The LLM
      // tool-call id is threaded through so task progress events can be
      // correlated with the chat's tool_call blocks.
      const result = await targetClient.callTool(originalName, args || {}, {
        toolCallId: toolCall.id,
        signal: options?.signal,
      });

      // Format response
      let formattedContent: string | MCPContentItem[] = "";
      if (typeof result.content === "string") {
        formattedContent = result.content;
      } else if (Array.isArray(result.content)) {
        formattedContent = result.content.map((item): MCPContentItem => {
          if (typeof item === "string") {
            return { type: "text", text: item } as MCPTextContent;
          }
          if (item.type === "text" || item.type === "image" || item.type === "resource") {
            return item as MCPContentItem;
          }
          if (item.type && item.text) {
            return { type: "text", text: item.text } as MCPTextContent;
          }
          return { type: "text", text: JSON.stringify(item) } as MCPTextContent;
        });
      } else if (result.content) {
        formattedContent = JSON.stringify(result.content);
      }

      const projectedContent = isCuaOwnedServer
        ? appendCuaResultProjections(
            formattedContent,
            originalName,
            (result as { structuredContent?: unknown }).structuredContent,
            result.isError === true,
          )
        : formattedContent;

      const response: MCPToolResponse = {
        toolCallId: toolCall.id,
        content: projectedContent,
        isError: result.isError,
      };

      // Trigger event
      this.ports.events.broadcast(MCP_EVENTS.TOOL_CALL_RESULT, response);

      return response;
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error("Unhandled error during tool call:", error);
      return {
        toolCallId: toolCall.id,
        content: `Error: Failed to execute tool '${toolCall.function.name}': ${errorMessage}`,
        isError: true,
      };
    }
  }

  // Get prompt template content by client name
  async getPromptByClient(
    clientName: string,
    promptName: string,
    params: Record<string, unknown> = {},
  ): Promise<unknown> {
    try {
      const clients = await this.getRunningClients();

      // Find the specified client
      const client = clients.find((c) => c.serverName === clientName);
      if (!client) {
        throw new Error(`MCP client not found: ${clientName}`);
      }

      if (typeof client.getPrompt !== "function") {
        throw new Error(`MCP client ${clientName} does not support getting prompt templates`);
      }

      return await client.getPrompt(promptName, params);
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error("Failed to get prompt template:", errorMessage);
      throw new Error(`Failed to get prompt template: ${errorMessage}`);
    }
  }

  /**
   * `completion/complete` against a specific server: argument suggestions for
   * prompts / resource templates (server-provided; empty when unsupported).
   */
  async completeArgumentByClient(
    clientName: string,
    params: CompleteRequest["params"],
  ): Promise<unknown> {
    try {
      const clients = await this.getRunningClients();

      const client = clients.find((c) => c.serverName === clientName);
      if (!client) {
        throw new Error(`MCP client not found: ${clientName}`);
      }

      if (typeof client.completeArgument !== "function") {
        throw new Error(`MCP client ${clientName} does not support argument completion`);
      }

      return await client.completeArgument(params);
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error("Failed to complete argument:", errorMessage);
      throw new Error(`Failed to complete argument: ${errorMessage}`);
    }
  }

  // Read resource content by client name
  async readResourceByClient(clientName: string, resourceUri: string): Promise<Resource> {
    try {
      const clients = await this.getRunningClients();

      // Find the specified client
      const client = clients.find((c) => c.serverName === clientName);
      if (!client) {
        throw new Error(`MCP client not found: ${clientName}`);
      }

      if (typeof client.readResource !== "function") {
        throw new Error(`MCP client ${clientName} does not support reading resources`);
      }

      return await client.readResource(resourceUri);
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error("Failed to read resource:", errorMessage);
      throw new Error(`Failed to read resource: ${errorMessage}`);
    }
  }

  // Permission management methods
  async grantPermission(
    serverName: string,
    permissionType: "read" | "write" | "all",
    remember: boolean = true,
    conversationId?: string,
  ): Promise<void> {
    console.log(
      `[ToolManager] Granting permission: ${permissionType} for server: ${serverName}, remember: ${remember}, conversationId: ${conversationId}`,
    );

    if (remember) {
      // Persist to configuration
      await this.updateServerPermissions(serverName, permissionType);
    } else {
      // Store in temporary session storage (memory only)
      if (conversationId) {
        const key = `${serverName}:${permissionType}`;
        const existing = this.sessionPermissions.get(conversationId) ?? new Set<string>();
        existing.add(key);
        this.sessionPermissions.set(conversationId, existing);
        console.log(`[ToolManager] Session permission stored: ${key} for conversation ${conversationId}`);
      } else {
        console.log(`[ToolManager] Temporary permission granted (no conversationId)`);
      }
    }
  }

  // Check session-level permission
  // Current session permission hierarchy: all > write > read
  checkSessionPermission(
    conversationId: string,
    serverName: string,
    permissionType: "read" | "write" | "all",
  ): boolean {
    const sessionPerms = this.sessionPermissions.get(conversationId);
    if (!sessionPerms) return false;

    const permissionLevelMap: Record<"read" | "write" | "all", number> = {
      read: 1,
      write: 2,
      all: 3,
    };
    const requiredLevel = permissionLevelMap[permissionType];
    const prefix = `${serverName}:`;

    for (const permKey of sessionPerms) {
      if (!permKey.startsWith(prefix)) continue;

      const storedPermission = permKey.slice(prefix.length) as "read" | "write" | "all";
      const storedLevel = permissionLevelMap[storedPermission];
      if (storedLevel >= requiredLevel) {
        console.log(
          `[ToolManager] Session auto-execute: server '${serverName}' has granted permission '${permKey}' in conversation '${conversationId}', required='${permissionType}'`,
        );
        return true;
      }
    }

    return false;
  }

  // Clear temporary permissions for the session
  clearSessionPermissions(conversationId: string): void {
    this.sessionPermissions.delete(conversationId);
  }

  private async updateServerPermissions(serverName: string, permissionType: "read" | "write" | "all"): Promise<void> {
    try {
      console.log(`[ToolManager] Updating server ${serverName} permissions: ${permissionType}`);
      const servers = await this.configPresenter.getMcpServers();
      const serverConfig = servers[serverName];

      if (serverConfig) {
        let autoApprove = [...(serverConfig.autoApprove || [])];

        // If 'all' permission already exists, no need to add specific permissions
        if (autoApprove.includes("all")) {
          console.log(`Server ${serverName} already has 'all' permissions`);
          return;
        }

        // If requesting 'all' permission, remove specific permissions and add 'all'
        if (permissionType === "all") {
          autoApprove = autoApprove.filter((p) => p !== "read" && p !== "write");
          autoApprove.push("all");
        } else {
          // Add the specific permission if not already present
          if (!autoApprove.includes(permissionType)) {
            autoApprove.push(permissionType);
          }
        }

        console.log(`[ToolManager] Before update - Server ${serverName} permissions:`, serverConfig.autoApprove || []);
        console.log(`[ToolManager] After update - Server ${serverName} permissions:`, autoApprove);

        // Update server configuration
        await this.configPresenter.updateMcpServer(serverName, {
          ...serverConfig,
          autoApprove,
        });

        console.log(`[ToolManager] Successfully updated server ${serverName} permissions to:`, autoApprove);

        // Verify the update by reading back
        const updatedServers = await this.configPresenter.getMcpServers();
        const updatedConfig = updatedServers[serverName];
        console.log(
          `[ToolManager] Verification - Server ${serverName} current permissions:`,
          updatedConfig?.autoApprove || [],
        );
      } else {
        console.error(`[ToolManager] Server configuration not found for: ${serverName}`);
      }
    } catch (error) {
      console.error("[ToolManager] Failed to update server permissions:", error);
    }
  }

  public destroy(): void {
    this.unsubClientList?.();
    this.unsubConfig?.();
    this.unsubServerStatus?.();
  }

  private readStringArg(value: unknown): string | undefined {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  }

  private isWindowsPathLike(value: string): boolean {
    return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\") || /[\\/]/.test(value);
  }

  private hasUrlLaunchTargets(args: Record<string, unknown>): boolean {
    return Array.isArray(args.urls) && args.urls.some((item) => this.readStringArg(item));
  }

  private async prepareCuaWindowsLaunchArgs(
    client: McpClient,
    args: Record<string, unknown>,
  ): Promise<{ ok: true; args: Record<string, unknown> } | { ok: false; error: string }> {
    const normalizedArgs = { ...args };
    const bundleId = this.readStringArg(normalizedArgs.bundle_id);
    const name = this.readStringArg(normalizedArgs.name);

    if (bundleId && !bundleId.includes("!") && this.isWindowsPathLike(bundleId)) {
      delete normalizedArgs.bundle_id;
      if (!this.readStringArg(normalizedArgs.path) && !this.readStringArg(normalizedArgs.launch_path)) {
        normalizedArgs.path = bundleId;
      }
      return { ok: true, args: normalizedArgs };
    }

    if (
      this.readStringArg(normalizedArgs.path) ||
      this.readStringArg(normalizedArgs.launch_path) ||
      this.readStringArg(normalizedArgs.aumid) ||
      (bundleId && bundleId.includes("!")) ||
      this.hasUrlLaunchTargets(normalizedArgs)
    ) {
      return { ok: true, args: normalizedArgs };
    }

    const target = bundleId || name;
    if (!target) {
      return { ok: true, args: normalizedArgs };
    }

    const apps = await this.listCuaWindowsApps(client);
    if (!apps) {
      return {
        ok: false,
        error:
          "Unable to validate the Windows app target before launching. Call list_apps first, then retry with a Windows name, path, launch_path, or aumid.",
      };
    }

    if (!this.matchesCuaWindowsApp(apps, target)) {
      return {
        ok: false,
        error: `Windows app target '${target}' was not found. Call list_apps first and use a Windows app name, path, launch_path, or aumid. Do not use macOS bundle ids on Windows.`,
      };
    }

    return { ok: true, args: normalizedArgs };
  }

  private async listCuaWindowsApps(client: McpClient): Promise<Array<Record<string, unknown>> | null> {
    try {
      const result = (await client.callTool("list_apps", {})) as {
        structuredContent?: unknown;
        content?: unknown;
      };
      const structured = result.structuredContent;
      if (structured && typeof structured === "object" && Array.isArray((structured as { apps?: unknown }).apps)) {
        return (structured as { apps: Array<Record<string, unknown>> }).apps;
      }

      const parsed = this.parseToolResultJsonObject(result.content);
      if (parsed && Array.isArray(parsed.apps)) {
        return parsed.apps as Array<Record<string, unknown>>;
      }
    } catch (error) {
      console.warn("[MCP] Failed to preflight CUA Windows launch target:", error);
    }
    return null;
  }

  private matchesCuaWindowsApp(apps: Array<Record<string, unknown>>, target: string): boolean {
    const normalizedTarget = this.normalizeWindowsAppIdentifier(target);
    return apps.some((app) => {
      const candidates = [app.name, app.bundle_id, app.launch_path, app.path, app.aumid].flatMap((value) =>
        this.windowsAppIdentifierCandidates(value),
      );
      return candidates.some(
        (candidate) =>
          candidate === normalizedTarget ||
          candidate.includes(normalizedTarget) ||
          normalizedTarget.includes(candidate),
      );
    });
  }

  private windowsAppIdentifierCandidates(value: unknown): string[] {
    const raw = this.readStringArg(value);
    if (!raw) {
      return [];
    }
    const normalized = this.normalizeWindowsAppIdentifier(raw);
    const basename = raw.split(/[\\/]/).pop();
    return basename && basename !== raw
      ? [normalized, this.normalizeWindowsAppIdentifier(basename)]
      : [normalized];
  }

  private normalizeWindowsAppIdentifier(value: string): string {
    return value
      .trim()
      .replace(/^"|"$/g, "")
      .toLowerCase();
  }

  private parseToolResultJsonObject(content: unknown): Record<string, unknown> | null {
    const text = Array.isArray(content)
      ? content
          .map((item) =>
            item && typeof item === "object" && "text" in item ? String((item as { text?: unknown }).text ?? "") : "",
          )
          .join("\n")
      : typeof content === "string"
        ? content
        : "";
    if (!text.trim()) {
      return null;
    }
    try {
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
}
