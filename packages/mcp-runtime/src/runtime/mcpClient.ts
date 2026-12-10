import { Client, UnauthorizedError, InMemoryTransport, SSEClientTransport, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Transport, ElicitResult, CompleteRequest, CreateMessageRequest, CreateMessageResult } from "@modelcontextprotocol/client";
import { ErrorCode, McpError } from "../protocol/errors";
import { substituteProjectDir } from "@argos/shared/mcpProjectScope";
import {
  CallToolResultSchema,
  CancelTaskResultSchema,
  CreateTaskResultSchema,
  GetTaskResultSchema,
} from "@modelcontextprotocol/core";
import path from "path";
import { pathToFileURL } from "node:url";
import { terminateProcessTree, createMinimalProcessEnvironment } from "@argos/backend-core";
import type { ChildProcess } from "node:child_process";
import type { McpHostPorts } from "../host/ports";
import { ArgosOAuthClientProvider, OAuthCallbackTimeoutError } from "./oauthProvider";

const MCP_EVENTS = {
  CLIENT_LIST_UPDATED: "mcp:client-list-updated",
  SERVER_STATUS_CHANGED: "mcp:server-status-changed",
  TOOL_CALL_RESULT: "mcp:tool-call-result",
  TOOL_CALL_PROGRESS: "mcp:tool-call-progress",
  SAMPLING_REQUEST: "mcp:sampling-request",
} as const;

import type {
  PromptListEntry,
  ToolCallResult,
  Tool,
  Prompt,
  ResourceListEntry,
  Resource,
  ChatMessage,
  McpSamplingRequestPayload,
  McpSamplingDecision,
} from "@argos/shared/presenter";

const ALLOWED_SAMPLING_IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

// `client.callTool()` validates against CallToolResult and rejects a task
// handle, so task-augmented calls go through `request()` with a schema that
// accepts either shape (task handle first, then a direct result).
const TaskOrToolResultSchema = CreateTaskResultSchema.or(CallToolResultSchema);
/** Delay between `tasks/get` polls when the server doesn't specify one. */
const TASK_POLL_INTERVAL_MS = 500;
/** Upper bound for waiting on a task-augmented tool call. */
const TASK_POLL_TIMEOUT_MS = 10 * 60_000;
/** Upper bound for an unanswered elicitation before it resolves as "cancel". */
export const ELICITATION_TIMEOUT_MS = 10 * 60_000;

// StdioClientTransport keeps the spawned agent child process on a private
// `_process` field. We access it to terminate the whole process tree on
// shutdown so stdio MCP servers do not outlive the app.
type StdioClientTransportProcessAccess = {
  _process?: ChildProcess;
};

// TODO: types for resources and prompts, types for Notifications https://github.com/modelcontextprotocol/typescript-sdk/blob/main/src/examples/client/simpleStreamableHttp.ts

// Ensure TypeScript can recognize SERVER_STATUS_CHANGED property
// Session management related types
interface SessionError extends Error {
  httpStatus?: number;
  isSessionExpired?: boolean;
}

/** v2 handler context: the request id lives under `mcpReq.id`. */
interface RequestHandlerContext {
  signal?: AbortSignal;
  mcpReq?: { id?: string | number; method?: string };
  [key: string]: unknown;
}

// Optional capability probes (listTools/listPrompts/listResources) are best
// effort: a server that does not implement one should be treated as "no items"
// rather than a hard failure. Detect both structured MCP method-not-found
// errors and message-based variants so optional probes stay quiet.
function isUnsupportedCapabilityError(error: unknown): boolean {
  if (error instanceof McpError && error.code === ErrorCode.MethodNotFound) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /method not found|unknown method|not supported|unsupported|mcp error -32601/i.test(message);
}

// Helper function to check if error is session-related
function isSessionError(error: unknown): error is SessionError {
  if (error instanceof Error) {
    const message = error.message.toLowerCase();

    // Check for specific MCP Streamable HTTP session error patterns
    const sessionErrorPatterns = [
      "no valid session",
      "session expired",
      "session not found",
      "invalid session",
      "session id",
      "mcp-session-id",
    ];

    const httpErrorPatterns = ["http 400", "http 404", "bad request", "not found"];

    // Check for session-specific errors first (high confidence)
    const hasSessionPattern = sessionErrorPatterns.some((pattern) => message.includes(pattern));
    if (hasSessionPattern) {
      return true;
    }

    // Check for HTTP errors that might be session-related (lower confidence)
    // Only treat as session error if it's an HTTP transport
    const hasHttpPattern = httpErrorPatterns.some((pattern) => message.includes(pattern));
    if (hasHttpPattern && (message.includes("posting") || message.includes("endpoint"))) {
      return true;
    }
  }
  return false;
}

// MCP client class
function optionalString(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" && field.trim() ? field : undefined;
}

export class McpClient {
  private client: Client | null = null;
  private transport: Transport | null = null;
  public serverName: string;
  public serverConfig: Record<string, unknown>;
  private isConnected: boolean = false;
  private oauthProvider: ArgosOAuthClientProvider | null = null;
  private oauthRetryCount = 0;
  // Scopes server-issued JSON-RPC ids (which restart at 0 per server and per
  // connection) so host-side sampling/elicitation ids never collide.
  private requestIdScope = Math.random().toString(36).slice(2, 10);
  private connectInFlight: Promise<void> | null = null;
  /** Bumped by disconnect(): an attempt from an older generation must not reconnect. */
  private connectGeneration = 0;
  private connectionTimeout: NodeJS.Timeout | null = null;
  private npmRegistry: string | null = null;
  private uvRegistry: string | null = null;
  private readonly ports: McpHostPorts;

  // Session management
  private isRecovering: boolean = false;
  private hasRestarted: boolean = false;

  // Cache
  private cachedTools: Tool[] | null = null;
  private cachedPrompts: PromptListEntry[] | null = null;
  private cachedResources: ResourceListEntry[] | null = null;

  constructor(
    serverName: string,
    serverConfig: Record<string, unknown>,
    ports: McpHostPorts,
    npmRegistry: string | null = null,
    uvRegistry: string | null = null,
  ) {
    this.serverName = serverName;
    this.serverConfig = serverConfig;
    this.ports = ports;
    this.npmRegistry = npmRegistry;
    this.uvRegistry = uvRegistry;
    this.ports.runtime.initializeRuntimes();
  }

  public processCommandWithArgs(command: string, args: string[]): { command: string; args: string[] } {
    this.ports.runtime.initializeRuntimes();
    return this.ports.runtime.processCommandWithArgs(command, args);
  }

  public expandPath(inputPath: string): string {
    return this.ports.runtime.expandPath(inputPath);
  }

  public get bunRuntimePath(): string | null {
    this.ports.runtime.initializeRuntimes();
    return this.ports.runtime.getBunRuntimePath();
  }

  public set bunRuntimePath(value: string | null) {
    this.ports.runtime.setBunRuntimePath(value);
  }

  public get uvRuntimePath(): string | null {
    this.ports.runtime.initializeRuntimes();
    return this.ports.runtime.getUvRuntimePath();
  }

  public set uvRuntimePath(value: string | null) {
    this.ports.runtime.setUvRuntimePath(value);
  }

  private getOAuthProvider(): ArgosOAuthClientProvider {
    if (!this.oauthProvider) {
      this.oauthProvider = new ArgosOAuthClientProvider({
        serverName: this.serverName,
        services: this.ports.services,
      });
    }
    return this.oauthProvider;
  }

  /** Best-effort sign-out: invalidate stored OAuth credentials (all or scoped). */
  async invalidateCredentials(scope?: "all" | "client" | "tokens" | "verifier" | "state" | "discovery"): Promise<void> {
    if (!this.oauthProvider) {
      this.oauthProvider = this.getOAuthProvider();
    }
    await this.oauthProvider.invalidateCredentials(scope);
  }

  // Connect to MCP server
  async connect(): Promise<void> {
    // Single-flight: concurrent callers (e.g. a reconnect click while the
    // OAuth browser flow is pending) share one attempt instead of racing and
    // tearing down each other's transport.
    if (this.connectInFlight) {
      return this.connectInFlight;
    }
    const attempt = this.connectOnce().finally(() => {
      if (this.connectInFlight === attempt) this.connectInFlight = null;
    });
    this.connectInFlight = attempt;
    return attempt;
  }

  private async connectOnce(): Promise<void> {
    const generation = this.connectGeneration;
    if (this.isConnected && this.client) {
      console.info(`MCP server ${this.serverName} is already running`);
      return;
    }
    // A new connection restarts the server-side id sequence.
    this.requestIdScope = Math.random().toString(36).slice(2, 10);

    try {
      console.info(`Starting MCP server ${this.serverName} (${String(this.serverConfig.type)})...`);

      // A static Authorization header (e.g. "Bearer <token>") is sent as-is with every request.
      // Opt-in OAuth (`oauth: true` on the server config) wraps the flow in a
      // full OAuthClientProvider instead: on 401 the SDK runs discovery + PKCE,
      // opens the browser via the host, and the loopback callback completes it.
      const customHeaders = this.serverConfig.customHeaders
        ? { ...(this.serverConfig.customHeaders as Record<string, string>) }
        : {};
      const authProvider = this.serverConfig.oauth === true ? this.getOAuthProvider() : undefined;
      // Pin the loopback redirect URI before the SDK reads clientMetadata /
      // redirectUrl for registration and the authorization request.
      await authProvider?.prepare();

      if (this.serverConfig.type === "inmemory") {
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        const _args = Array.isArray(this.serverConfig.args) ? this.serverConfig.args : [];
        const _env = this.serverConfig.env ? (this.serverConfig.env as Record<string, unknown>) : {};
        const _server = this.ports.services.getInMemoryServer?.(this.serverName, _args as never, _env as never);
        if (!_server) {
          throw new McpError(ErrorCode.InvalidParams, `In-memory MCP server not supported: ${this.serverName}`);
        }
        _server.startServer(serverTransport);
        this.transport = clientTransport;
      } else if (this.serverConfig.type === "stdio") {
        // Initialize runtime paths if not already done
        this.ports.runtime.initializeRuntimes();

        // Create appropriate transport
        let command = this.serverConfig.command as string;
        let args = this.serverConfig.args as string[];

        // One process serves every session here, so a project-scoped server
        // (`${projectDir}` in its args) is scoped to its configured folder.
        // Substitute before env expansion so a `projectDir` env var can't win.
        const rawWorkingDir = typeof this.serverConfig.cwd === "string" ? this.serverConfig.cwd.trim() : "";
        const workingDir = rawWorkingDir ? this.ports.runtime.expandPath(rawWorkingDir) : "";
        const scopedArgs = substituteProjectDir(args, workingDir || null);
        if (!scopedArgs) {
          throw new McpError(
            ErrorCode.InvalidParams,
            `${this.serverName} works on one project folder. Set its working folder in the server settings, or use it from an ACP agent, which scopes it to the session's project.`,
          );
        }

        // Handle path expansion (including ~ and environment variables)
        command = this.ports.runtime.expandPath(command);
        args = scopedArgs.map((arg) => this.ports.runtime.expandPath(arg));

        const HOME_DIR = this.ports.paths.homeDir();

        // Define allowed environment variables whitelist
        const allowedEnvVars = [
          "PATH",
          "path",
          "Path",
          "npm_config_registry",
          "npm_config_cache",
          "npm_config_prefix",
          "npm_config_tmp",
          "NPM_CONFIG_REGISTRY",
          "NPM_CONFIG_CACHE",
          "NPM_CONFIG_PREFIX",
          "NPM_CONFIG_TMP",
          // 'GRPC_PROXY',
          // 'grpc_proxy'
        ];

        // Fix env type issue
        const env: Record<string, string> = {};

        // Handle command and argument replacement
        const processedCommand = this.ports.runtime.processCommandWithArgs(command, args);
        command = processedCommand.command;
        args = processedCommand.args;

        // Determine if it's Node.js/UV related command
        const isNodeCommand = ["node", "npm", "npx", "uv", "uvx"].some(
          (cmd) => command.includes(cmd) || args.some((arg) => arg.includes(cmd)),
        );

        if (this.serverConfig.inheritEnv === "minimal") {
          Object.assign(env, createMinimalProcessEnvironment(process.env, process.platform));

          const existingPaths: string[] = [];
          if (env.PATH) {
            existingPaths.push(env.PATH);
          }
          if (env.Path) {
            existingPaths.push(env.Path);
          }

          const defaultPaths = this.ports.runtime.getDefaultPaths(HOME_DIR);
          const allPaths = [...existingPaths, ...defaultPaths];
          const uvRuntimePath = this.ports.runtime.getUvRuntimePath();
          const bunRuntimePath = this.ports.runtime.getBunRuntimePath();
          if (process.platform === "win32") {
            if (uvRuntimePath) {
              allPaths.unshift(uvRuntimePath);
            }
            if (bunRuntimePath) {
              allPaths.unshift(bunRuntimePath);
            }
          } else {
            if (uvRuntimePath) {
              allPaths.unshift(uvRuntimePath);
            }
            if (bunRuntimePath) {
              allPaths.unshift(path.dirname(bunRuntimePath));
            }
          }

          const { key, value } = this.ports.runtime.normalizePathEnv(allPaths);
          env[key] = value;
        } else if (isNodeCommand) {
          // Node.js/UV commands use whitelist processing
          if (process.env) {
            const existingPaths: string[] = [];

            // Collect all PATH-related values
            Object.entries(process.env).forEach(([key, value]) => {
              if (value !== undefined) {
                if (["PATH", "Path", "path"].includes(key)) {
                  existingPaths.push(value);
                } else if (allowedEnvVars.includes(key) && !["PATH", "Path", "path"].includes(key)) {
                  env[key] = value;
                }
              }
            });

            // Get default paths
            const defaultPaths = this.ports.runtime.getDefaultPaths(HOME_DIR);

            // Merge all paths
            const allPaths = [...existingPaths, ...defaultPaths];
            // Add runtime paths
            const uvRuntimePath = this.ports.runtime.getUvRuntimePath();
            const bunRuntimePath = this.ports.runtime.getBunRuntimePath();
            if (process.platform === "win32") {
              // On Windows, only add node and uv paths
              if (uvRuntimePath) {
                allPaths.unshift(uvRuntimePath);
              }
              if (bunRuntimePath) {
                allPaths.unshift(bunRuntimePath);
              }
            } else {
              // Other platforms priority: node > uv
              if (uvRuntimePath) {
                allPaths.unshift(uvRuntimePath);
              }
              if (bunRuntimePath) {
                allPaths.unshift(path.dirname(bunRuntimePath));
              }
            }

            // Normalize and set PATH
            const { key, value } = this.ports.runtime.normalizePathEnv(allPaths);
            env[key] = value;
          }
        } else {
          // Non-Node.js/UV commands: keep all system env vars, only supplement PATH
          Object.entries(process.env).forEach(([key, value]) => {
            if (value !== undefined) {
              env[key] = value;
            }
          });

          // Supplement PATH
          const existingPaths: string[] = [];
          if (env.PATH) {
            existingPaths.push(env.PATH);
          }
          if (env.Path) {
            existingPaths.push(env.Path);
          }

          // Get default paths
          const defaultPaths = this.ports.runtime.getDefaultPaths(HOME_DIR);

          // Merge all paths
          const allPaths = [...existingPaths, ...defaultPaths];
          // Add runtime paths
          const uvRuntimePath = this.ports.runtime.getUvRuntimePath();
          const bunRuntimePath = this.ports.runtime.getBunRuntimePath();
          if (process.platform === "win32") {
            // On Windows, only add node and uv paths
            if (uvRuntimePath) {
              allPaths.unshift(uvRuntimePath);
            }
            if (bunRuntimePath) {
              allPaths.unshift(bunRuntimePath);
            }
          } else {
            // Other platforms priority: node > uv
            if (uvRuntimePath) {
              allPaths.unshift(uvRuntimePath);
            }
            if (bunRuntimePath) {
              allPaths.unshift(path.join(bunRuntimePath, "bin"));
            }
          }

          // Normalize and set PATH
          const { key, value } = this.ports.runtime.normalizePathEnv(allPaths);
          env[key] = value;
        }

        // Add custom environment variables
        if (this.serverConfig.env) {
          Object.entries(this.serverConfig.env as Record<string, unknown>).forEach(([key, value]) => {
            if (value !== undefined) {
              const stringValue = String(value ?? "");
              // If PATH-related, merge into the main PATH
              if (["PATH", "Path", "path"].includes(key)) {
                const currentPathKey = process.platform === "win32" ? "Path" : "PATH";
                const separator = process.platform === "win32" ? ";" : ":";
                env[currentPathKey] = env[currentPathKey]
                  ? `${stringValue}${separator}${env[currentPathKey]}`
                  : stringValue;
              } else {
                env[key] = stringValue;
              }
            }
          });
        }

        if (this.npmRegistry) {
          env.npm_config_registry = this.npmRegistry;
        }

        if (this.uvRegistry) {
          env.UV_DEFAULT_INDEX = this.uvRegistry;
          env.PIP_INDEX_URL = this.uvRegistry;
        }

        // console.log('mcp env', command, env, args)
        this.transport = new StdioClientTransport({
          command,
          args,
          env,
          // Run in the configured folder; MCP roots already advertise it.
          cwd: workingDir || undefined,
          stderr: "pipe",
        });
        (this.transport as StdioClientTransport).stderr?.on("data", (data) => {
          console.info("mcp StdioClientTransport error", this.serverName, data.toString());
        });
      } else if (this.serverConfig.baseUrl && this.serverConfig.type === "sse") {
        this.transport = new SSEClientTransport(new URL(this.serverConfig.baseUrl as string), {
          requestInit: { headers: customHeaders },
          authProvider,
        });
      } else if (this.serverConfig.baseUrl && this.serverConfig.type === "http") {
        this.transport = new StreamableHTTPClientTransport(new URL(this.serverConfig.baseUrl as string), {
          requestInit: { headers: customHeaders },
          authProvider,
        });
      } else {
        throw new Error(`Unsupported transport type: ${this.serverConfig.type}`);
      }

      // Create MCP client
      this.client = new Client(
        { name: "Argos", version: this.ports.paths.appVersion() },
        {
          ...(this.serverConfig.type === "http" ? { versionNegotiation: { mode: "auto" as const } } : {}),
          capabilities: {
            sampling: {},
            // Only advertise elicitation when the host can actually ask the user.
            ...(this.ports.services.handleElicitationRequest ? { elicitation: {} } : {}),
            roots: { listChanged: false },
            experimental: {
              tasks: { list: {}, cancel: {} },
            },
          },
        },
      );

      // Set up notification handler
      this.registerNotificationHandlers();

      // Register sampling request handler. For spec methods the v2 SDK passes
      // the full validated request ({ method, params }), not the params alone.
      this.client.setRequestHandler("sampling/createMessage", async (request, extra) => {
        return this.handleSamplingCreateMessage(
          request.params as unknown as CreateMessageRequest["params"],
          extra as unknown as RequestHandlerContext,
        );
      });

      // Register elicitation request handler (server asks the user a question)
      if (this.ports.services.handleElicitationRequest) {
        this.client.setRequestHandler("elicitation/create", async (request, extra) => {
          return this.handleElicitationCreate(request.params, extra as unknown as RequestHandlerContext);
        });
      }

      // Register roots handler (server asks which directories Argos exposes)
      this.client.setRequestHandler("roots/list", async () => {
        return this.handleListRoots();
      });

      // Set connection timeout
      const timeoutPromise = new Promise<void>((_, reject) => {
        this.connectionTimeout = setTimeout(
          () => {
            console.error(`Connection to MCP server ${this.serverName} timed out`);
            reject(new Error(`Connection to MCP server ${this.serverName} timed out`));
          },
          5 * 60 * 1000,
        ); // 5 minutes
      });

      // Connect to the server
      const connectPromise = this.client
        .connect(this.transport)
        .then(() => {
          // Clear timeout
          if (this.connectionTimeout) {
            clearTimeout(this.connectionTimeout);
            this.connectionTimeout = null;
          }

          this.isConnected = true;
          this.oauthRetryCount = 0;
          console.info(`MCP server ${this.serverName} connected successfully`);

          // Emit server status change event
          this.ports.events.broadcast(MCP_EVENTS.SERVER_STATUS_CHANGED, {
            name: this.serverName,
            status: "running",
          });
        })
        .catch((error) => {
          console.error(`Failed to connect to MCP server ${this.serverName}:`, error);
          throw error;
        });

      // Wait for connection to complete or time out
      await Promise.race([connectPromise, timeoutPromise]);
    } catch (error) {
      // OAuth: on 401 the SDK ran the provider up to the redirect step. Wait
      // for the browser round-trip, exchange the code via the transport's
      // finishAuth, then retry the connect once with the stored tokens.
      if (this.oauthProvider && error instanceof UnauthorizedError) {
        if (this.oauthRetryCount >= 1) {
          // Still unauthorized right after a completed authorization: give up
          // for this attempt instead of looping through the browser again.
          this.oauthRetryCount = 0;
          await this.oauthProvider.stopAuthorization();
        } else {
          console.info(`[MCP] Server ${this.serverName} requires authorization; waiting for the browser flow`);
          const authTransport = this.transport as StreamableHTTPClientTransport | SSEClientTransport | null;
          try {
            const callbackUrl = await this.oauthProvider.waitForAuthorization();
            await this.oauthProvider.stopAuthorization();
            const params = this.oauthProvider.validateCallback(callbackUrl);
            if (!authTransport || typeof authTransport.finishAuth !== "function") {
              throw new Error("Transport does not support completing the OAuth flow");
            }
            await authTransport.finishAuth(params);
          } catch (authError) {
            console.error(`[MCP] OAuth flow failed for server ${this.serverName}:`, authError);
            this.oauthRetryCount = 0;
            await this.oauthProvider.stopAuthorization();
            if (authError instanceof OAuthCallbackTimeoutError) {
              // The browser never returned. The usual cause is an error page at
              // the authorization server (e.g. "invalid_client" after it dropped
              // our dynamic registration), so re-register on the next attempt
              // instead of failing the same way forever.
              await this.oauthProvider.invalidateCredentials("client");
              authError = new Error(
                `Authorization for ${this.serverName} did not complete in the browser. ` +
                  "If the page showed an error, retry: Argos will register again.",
              );
            }
            await this.cleanupResources();
            this.ports.events.broadcast(MCP_EVENTS.SERVER_STATUS_CHANGED, {
              name: this.serverName,
              status: "stopped",
            });
            throw authError instanceof Error ? authError : new Error(String(authError));
          }
          await this.cleanupResources();
          if (generation !== this.connectGeneration) {
            // Stopped while the browser flow was open: tokens are saved, but do
            // not resurrect a client the server manager already dropped.
            this.oauthRetryCount = 0;
            throw new Error(`Connection to ${this.serverName} was stopped during authorization`);
          }
          this.oauthRetryCount = 1;
          console.info(`[MCP] Authorization complete; reconnecting to ${this.serverName}`);
          this.oauthProvider.setInteractive(false);
          try {
            return await this.connectOnce();
          } finally {
            this.oauthProvider.setInteractive(true);
          }
        }
      }
      this.oauthRetryCount = 0;

      // Clear timeout
      if (this.connectionTimeout) {
        clearTimeout(this.connectionTimeout);
        this.connectionTimeout = null;
      }

      // Clean up resources
      await this.cleanupResources();

      console.error(`Failed to connect to MCP server ${this.serverName}:`, error);

      // Emit server status change event
      this.ports.events.broadcast(MCP_EVENTS.SERVER_STATUS_CHANGED, {
        name: this.serverName,
        status: "stopped",
      });

      throw error;
    }
  }

  // Disconnect from the MCP server
  async disconnect(): Promise<void> {
    this.connectGeneration += 1;
    if (this.connectInFlight && this.oauthProvider) {
      // A pending browser authorization would otherwise keep waiting and
      // reconnect on a late callback; stopping it rejects the wait.
      await this.oauthProvider.stopAuthorization().catch(() => undefined);
    }
    if (!this.isConnected || !this.client) {
      return;
    }

    try {
      // Use internal disconnect method for normal disconnection
      await this.internalDisconnect();
    } catch (error) {
      console.error(`Failed to disconnect from MCP server ${this.serverName}:`, error);
      throw error;
    }
  }

  // Clean up resources
  private async cleanupResources(): Promise<void> {
    // Clear timeout timer
    if (this.connectionTimeout) {
      clearTimeout(this.connectionTimeout);
      this.connectionTimeout = null;
    }

    // Close transport. Null the reference first so concurrent callers don't
    // double-close; terminate the stdio child process tree before closing.
    const transport = this.transport;
    this.transport = null;
    if (transport) {
      try {
        await this.closeTransport(transport);
      } catch (error) {
        console.error(`Failed to close MCP transport:`, error);
      }
    }

    // Reset state
    this.client = null;
    this.isConnected = false;

    // Clear cache
    this.cachedTools = null;
    this.cachedPrompts = null;
    this.cachedResources = null;
  }

  // Terminate the stdio child process tree (if any) before closing the
  // transport, so quitting the app does not orphan stdio MCP servers.
  private async closeTransport(transport: Transport): Promise<void> {
    try {
      if (transport instanceof StdioClientTransport) {
        const child = (transport as unknown as StdioClientTransportProcessAccess)._process;
        if (child) {
          await terminateProcessTree(child, { graceMs: 2000 });
        }
      }
    } catch (error) {
      console.error(`Failed to terminate MCP stdio process tree for ${this.serverName}:`, error);
    }

    await transport.close();
  }

  // Register notification handlers
  private registerNotificationHandlers(): void {
    if (!this.client) {
      return;
    }

    // Tool list changed notification - clear tool cache and actively refresh
    this.client.setNotificationHandler("notifications/tools/list_changed", async () => {
      console.info(`[MCP] Tools list changed for server: ${this.serverName}`);
      this.cachedTools = null;
      // Actively refresh tool list
      try {
        await this.listTools();
      } catch (error) {
        console.warn(`[MCP] Failed to refresh tools after notification:`, error);
      }
    });

    // Prompt list changed notification - clear prompt cache and actively refresh
    this.client.setNotificationHandler("notifications/prompts/list_changed", async () => {
      console.info(`[MCP] Prompts list changed for server: ${this.serverName}`);
      this.cachedPrompts = null;
      // Actively refresh prompt list
      try {
        await this.listPrompts();
      } catch (error) {
        console.warn(`[MCP] Failed to refresh prompts after notification:`, error);
      }
    });

    // Resource list changed notification - clear resource cache and actively refresh
    this.client.setNotificationHandler("notifications/resources/list_changed", async () => {
      console.info(`[MCP] Resources list changed for server: ${this.serverName}`);
      this.cachedResources = null;
      // Actively refresh resource list
      try {
        await this.listResources();
      } catch (error) {
        console.warn(`[MCP] Failed to refresh resources after notification:`, error);
      }
    });

    // Resource updated notification - clear resource cache and actively refresh
    this.client.setNotificationHandler("notifications/resources/updated", async (params) => {
      console.info(`[MCP] Resource updated for server: ${this.serverName}`, params);
      this.cachedResources = null;
      // Actively refresh resource list
      try {
        await this.listResources();
      } catch (error) {
        console.warn(`[MCP] Failed to refresh resources after update notification:`, error);
      }
    });

    // Logging message notification - just log the message
    this.client.setNotificationHandler("notifications/message", async (params) => {
      console.info(`[MCP] Log message from server ${this.serverName}:`, params);
    });
  }

  private async handleSamplingCreateMessage(
    params: CreateMessageRequest["params"],
    extra: RequestHandlerContext,
  ): Promise<CreateMessageResult> {
    const safeParams = params ?? {};
    const requestId = this.resolveSamplingRequestId(extra);
    const { payload, chatMessages } = this.prepareSamplingContext(requestId, safeParams);

    const decisionPromise = this.ports.services.handleSamplingRequest!(payload) as Promise<McpSamplingDecision>;
    const signal = extra?.signal as AbortSignal | undefined;

    let decision: McpSamplingDecision;
    if (signal) {
      decision = await new Promise<McpSamplingDecision>((resolve, reject) => {
        const onAbort = () => {
          signal.removeEventListener("abort", onAbort);
          void this.ports.services
            .cancelSamplingRequest!(payload.requestId, "cancelled by server")
            .catch((error) => {
              console.warn(`[MCP] Failed to cancel sampling request ${payload.requestId}:`, error);
            });
          reject(new McpError(ErrorCode.RequestTimeout, "Sampling request cancelled"));
        };

        if (signal.aborted) {
          onAbort();
          return;
        }

        signal.addEventListener("abort", onAbort, { once: true });
        decisionPromise
          .then((value) => {
            signal.removeEventListener("abort", onAbort);
            resolve(value);
          })
          .catch((error) => {
            signal.removeEventListener("abort", onAbort);
            reject(error);
          });
      });
    } else {
      decision = await decisionPromise;
    }

    if (!decision.approved) {
      throw new McpError(ErrorCode.InvalidRequest, "User rejected sampling request");
    }

    if (!decision.providerId || !decision.modelId) {
      throw new McpError(ErrorCode.InvalidParams, "No model selected for sampling request");
    }

    let assistantText = "";
    try {
      assistantText = await (
        this.ports.services.generateCompletionStandalone as (...args: unknown[]) => Promise<string>
      )(
        decision.providerId,
        chatMessages,
        decision.modelId,
        undefined,
        safeParams.maxTokens,
      );
    } catch (error) {
      console.error(`[MCP] Sampling request failed for server ${this.serverName}:`, error);
      throw new McpError(ErrorCode.InternalError, error instanceof Error ? error.message : "Sampling request failed");
    }

    const modelName = this.resolveModelDisplayName(decision.providerId, decision.modelId) ?? decision.modelId;

    const result: CreateMessageResult = {
      role: "assistant",
      model: modelName,
      stopReason: "endTurn",
      content: {
        type: "text",
        text: assistantText ?? "",
      },
    };

    return result;
  }

  /**
   * MCP elicitation: the server asks the user a structured question (form
   * schema) or for confirmation. The host surfaces it interactively and
   * answers with `{ action: "accept"|"decline"|"cancel", content? }`.
   */
  private async handleElicitationCreate(rawParams: unknown, extra: RequestHandlerContext): Promise<ElicitResult> {
    const services = this.ports.services;
    if (!services.handleElicitationRequest) {
      console.warn(`[MCP] Server ${this.serverName} requested elicitation but the host has no support; declining`);
      return { action: "decline" };
    }

    const params = ((rawParams ?? {}) as {
      message?: unknown;
      requestedSchema?: unknown;
    });
    const requestId = this.resolveSamplingRequestId(extra);
    const payload = {
      requestId,
      serverName: this.serverName,
      message: typeof params.message === "string" ? params.message : "",
      requestedSchema: params.requestedSchema ?? {},
    };

    const decisionPromise = services.handleElicitationRequest(payload) as Promise<{
      action?: unknown;
      content?: unknown;
    }>;
    const signal = extra?.signal as AbortSignal | undefined;

    const cancelOnHost = (reason: string) => {
      void services.cancelElicitationRequest?.(payload.requestId, reason).catch((error) => {
        console.warn(`[MCP] Failed to cancel elicitation request ${payload.requestId}:`, error);
      });
    };

    try {
      // Bounded wait on every host: the server's request is aborted by the
      // server (signal) or, if the user never answers, times out as "cancel"
      // so the tool call that triggered it cannot hang forever.
      const decision = await new Promise<{ action?: unknown; content?: unknown }>((resolve, reject) => {
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          fn();
        };
        const onAbort = () =>
          finish(() => {
            cancelOnHost("cancelled by server");
            reject(new McpError(ErrorCode.RequestTimeout, "Elicitation cancelled"));
          });
        const timer = setTimeout(
          () =>
            finish(() => {
              console.warn(`[MCP] Elicitation ${payload.requestId} from ${this.serverName} timed out; cancelling`);
              cancelOnHost("timed out waiting for the user");
              resolve({ action: "cancel" });
            }),
          ELICITATION_TIMEOUT_MS,
        );
        (timer as { unref?: () => void }).unref?.();

        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        decisionPromise.then(
          (value) => finish(() => resolve(value)),
          (error) => finish(() => reject(error)),
        );
      });

      const action = typeof decision.action === "string" ? decision.action : "cancel";
      if (action !== "accept" && action !== "decline" && action !== "cancel") {
        return { action: "cancel" };
      }
      const result: Record<string, unknown> = { action };
      if (action === "accept" && decision.content && typeof decision.content === "object") {
        result.content = decision.content;
      }
      return result as ElicitResult;
    } catch (error) {
      if (error instanceof McpError) throw error;
      console.warn(`[MCP] Elicitation failed for server ${this.serverName}, declining:`, error);
      return { action: "decline" };
    }
  }

  /**
   * MCP roots: expose the server's own working directory as the single
   * filesystem root Argos grants it (stdio servers only; remote servers
   * have no cwd). Callers must treat an empty list as "no roots".
   */
  private handleListRoots(): { roots: Array<{ uri: string; name: string }> } {
    const cwd = typeof this.serverConfig.cwd === "string" ? this.serverConfig.cwd.trim() : "";
    if (!cwd) {
      return { roots: [] };
    }
    const uri = pathToFileURL(cwd).href;
    return { roots: [{ uri, name: path.basename(cwd) || cwd }] };
  }

  private resolveSamplingRequestId(extra: RequestHandlerContext): string {
    const rawId = extra?.mcpReq?.id;
    if (typeof rawId === "string" || typeof rawId === "number") {
      return `${this.serverName}:${this.requestIdScope}:${String(rawId)}`;
    }
    return `${this.serverName}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  private prepareSamplingContext(
    requestId: string,
    params: CreateMessageRequest["params"],
  ): { payload: McpSamplingRequestPayload; chatMessages: ChatMessage[] } {
    const payload: McpSamplingRequestPayload = {
      requestId,
      serverName: this.serverName,
      serverLabel: this.getServerLabel(),
      systemPrompt: typeof params?.systemPrompt === "string" ? params.systemPrompt : undefined,
      maxTokens: typeof params?.maxTokens === "number" ? params.maxTokens : undefined,
      modelPreferences: this.normalizeModelPreferences(params?.modelPreferences),
      requiresVision: false,
      messages: [],
    };

    const chatMessages: ChatMessage[] = [];

    if (payload.systemPrompt) {
      chatMessages.push({ role: "system", content: payload.systemPrompt });
    }

    const messageList = Array.isArray(params?.messages) ? params.messages : [];

    for (const message of messageList) {
      if (!message || (message.role !== "user" && message.role !== "assistant")) {
        continue;
      }

      const rawContent = message.content;
      if (!rawContent || typeof rawContent !== "object" || !("type" in rawContent)) {
        throw new McpError(ErrorCode.InvalidParams, "Invalid sampling message content received");
      }

      const content = rawContent as { type: string } & Record<string, unknown>;

      if (content.type === "text") {
        const text = typeof content.text === "string" ? content.text : "";
        payload.messages.push({ role: message.role, type: "text", text });
        chatMessages.push({ role: message.role, content: text });
      } else if (content.type === "image") {
        const rawMimeType = typeof content.mimeType === "string" ? content.mimeType : undefined;
        const normalizedMimeType = rawMimeType?.toLowerCase();

        if (normalizedMimeType && !ALLOWED_SAMPLING_IMAGE_MIME_TYPES.has(normalizedMimeType)) {
          throw new McpError(ErrorCode.InvalidParams, `Unsupported sampling image mime type: ${rawMimeType}`);
        }

        const mimeType = normalizedMimeType ?? "image/png";
        const data = this.sanitizeSamplingImageData(content.data);
        const dataUrl = `data:${mimeType};base64,${data}`;
        payload.messages.push({
          role: message.role,
          type: "image",
          dataUrl,
          mimeType,
        });
        payload.requiresVision = true;
        chatMessages.push({
          role: message.role,
          content: [
            {
              type: "image_url",
              image_url: { url: dataUrl, detail: "auto" as const },
            },
          ],
        });
      } else if (content.type === "audio") {
        throw new McpError(ErrorCode.InvalidParams, "Audio sampling content is not supported by this client");
      } else {
        throw new McpError(
          ErrorCode.InvalidParams,
          `Unsupported sampling content type: ${String((content as { type?: unknown }).type)}`,
        );
      }
    }

    return { payload, chatMessages };
  }

  private sanitizeSamplingImageData(rawData: unknown): string {
    if (typeof rawData !== "string") {
      throw new McpError(ErrorCode.InvalidParams, "Invalid sampling image payload received");
    }

    const sanitized = rawData.replace(/\s+/g, "");

    if (!sanitized) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid sampling image payload received");
    }

    if (sanitized.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(sanitized)) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid sampling image payload received");
    }

    let decoded: Buffer;

    try {
      decoded = Buffer.from(sanitized, "base64");
    } catch {
      throw new McpError(ErrorCode.InvalidParams, "Invalid sampling image payload received");
    }

    if (!decoded.length) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid sampling image payload received");
    }

    const reencoded = decoded.toString("base64");

    if (reencoded.replace(/=+$/, "") !== sanitized.replace(/=+$/, "")) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid sampling image payload received");
    }

    return sanitized;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private normalizeModelPreferences(preferences: any): McpSamplingRequestPayload["modelPreferences"] {
    if (!preferences || typeof preferences !== "object") {
      return undefined;
    }

    const normalized: McpSamplingRequestPayload["modelPreferences"] = {};

    if (typeof preferences.costPriority === "number") {
      normalized.costPriority = preferences.costPriority;
    }
    if (typeof preferences.speedPriority === "number") {
      normalized.speedPriority = preferences.speedPriority;
    }
    if (typeof preferences.intelligencePriority === "number") {
      normalized.intelligencePriority = preferences.intelligencePriority;
    }
    if (Array.isArray(preferences.hints)) {
      normalized.hints = preferences.hints.map((hint: { name?: unknown }) => ({
        name: typeof hint?.name === "string" ? hint.name : undefined,
      }));
    }

    if (
      normalized.costPriority === undefined &&
      normalized.speedPriority === undefined &&
      normalized.intelligencePriority === undefined &&
      (!normalized.hints || normalized.hints.length === 0)
    ) {
      return undefined;
    }

    return normalized;
  }

  private getServerLabel(): string | undefined {
    const config = this.serverConfig;
    if (!config) {
      return undefined;
    }

    const candidates: Array<string | undefined> = [
      typeof config["descriptions"] === "string" ? (config["descriptions"] as string) : undefined,
      typeof config["description"] === "string" ? (config["description"] as string) : undefined,
      typeof config["name"] === "string" ? (config["name"] as string) : undefined,
    ];

    return candidates.find((label) => label && label.trim().length > 0);
  }

  private resolveModelDisplayName(providerId: string, modelId: string): string | undefined {
    try {
      const models = (this.ports.services.getProviderModels?.(providerId) as Array<{ id?: string; name?: string }>) || [];
      const match = models.find((model) => model.id === modelId);
      if (match?.name) {
        return match.name;
      }

      const customModels = (this.ports.services.getCustomModels?.(providerId) as Array<{ id?: string; name?: string }>) || [];
      const customMatch = customModels.find((model) => model.id === modelId);
      if (customMatch?.name) {
        return customMatch.name;
      }
    } catch (error) {
      console.warn(`[MCP] Failed to resolve model display name for ${providerId}/${modelId}:`, error);
    }

    return undefined;
  }

  // Check if the server is running
  isServerRunning(): boolean {
    return this.isConnected && !!this.client;
  }

  // Check and handle session errors by restarting the service
  private async checkAndHandleSessionError(error: unknown): Promise<void> {
    if (isSessionError(error) && !this.isRecovering) {
      // If already restarted once and still getting session errors, stop the service
      if (this.hasRestarted) {
        console.error(`Session error persists after restart for server ${this.serverName}, stopping service...`, error);
        await this.stopService();
        throw new Error(
          `MCP service ${this.serverName} still has session errors after restart, service has been stopped`,
        );
      }

      console.warn(`Session error detected for server ${this.serverName}, restarting service...`, error);

      this.isRecovering = true;

      try {
        // Clean up current connection
        await this.cleanupResources();

        // Clear all caches to ensure fresh data after reconnection
        this.cachedTools = null;
        this.cachedPrompts = null;
        this.cachedResources = null;

        // Mark as restarted
        this.hasRestarted = true;

        console.info(`Service ${this.serverName} restarted due to session error`);
      } catch (restartError) {
        console.error(`Failed to restart service ${this.serverName}:`, restartError);
      } finally {
        this.isRecovering = false;
      }
    }
  }

  // Stop the service completely due to persistent session errors
  private async stopService(): Promise<void> {
    try {
      // Use the same disconnect logic but with different reason
      await this.internalDisconnect("persistent session errors");
    } catch (error) {
      console.error(`Failed to stop service ${this.serverName}:`, error);
    }
  }

  // Internal disconnect with custom reason
  private async internalDisconnect(reason?: string): Promise<void> {
    // Clean up all resources
    await this.cleanupResources();

    const logMessage = reason
      ? `MCP service ${this.serverName} has been stopped due to ${reason}`
      : `Disconnected from MCP server: ${this.serverName}`;

    console.log(logMessage);

    // Trigger server status changed event to notify the system
    this.ports.events.broadcast(MCP_EVENTS.SERVER_STATUS_CHANGED, {
      name: this.serverName,
      status: "stopped",
    });
  }

  // Call MCP tool
  async callTool(
    toolName: string,
    args: Record<string, unknown>,
    options?: { toolCallId?: string; signal?: AbortSignal },
  ): Promise<ToolCallResult> {
    return this.callToolAttempt(toolName, args, options, false);
  }

  private async callToolAttempt(
    toolName: string,
    args: Record<string, unknown>,
    options: { toolCallId?: string; signal?: AbortSignal } | undefined,
    retriedAfterSessionError: boolean,
  ): Promise<ToolCallResult> {
    // Set once the server accepted the call as a task: from then on the work
    // may be running, so a lost session must not start it again.
    const attempt = { taskCreated: false };
    try {
      if (!this.isConnected) {
        await this.connect();
      }

      if (!this.client) {
        throw new Error(`MCP client ${this.serverName} not initialized`);
      }

      // Prefer v2-native task augmentation: servers that advertise
      // tasks.requests.tools.call run the call as a task (progress polled via
      // tasks/get, final result via tasks/result), while plain servers yield
      // the direct result.
      const streamed = await this.callToolWithTaskAugmentation(
        toolName,
        args,
        options?.toolCallId,
        options?.signal,
        attempt,
      );
      let result: ToolCallResult;
      if (streamed !== null) {
        result = streamed;
        this.hasRestarted = false;
      } else {
        // Probing task support may have hit a session error that dropped the
        // connection; reconnect instead of calling through a null client.
        if (!this.isConnected || !this.client) {
          await this.connect();
        }
        const client = this.client;
        if (!client) {
          throw new Error(`MCP client ${this.serverName} not initialized`);
        }
        // Call the tool
        const params = { name: toolName, arguments: args };
        result = (await (options?.signal
          ? client.callTool(params, { signal: options.signal })
          : client.callTool(params))) as ToolCallResult;

        // Reset restart flag on successful call
        this.hasRestarted = false;
      }

      // Check result
      if (result.isError) {
        const errorText = result.content && result.content[0] ? result.content[0].text : "Unknown error";
        // If the call fails, clear the tool cache so it is re-fetched next time
        this.cachedTools = null;
        return {
          isError: true,
          content: [{ type: "error", text: errorText }],
        };
      }
      return result;
    } catch (error) {
      // A user STOP is not a server failure: keep the tool cache and session.
      if (options?.signal?.aborted) {
        throw error;
      }
      // Check and handle session errors (throws if they persist after a restart)
      await this.checkAndHandleSessionError(error);

      // The server rejected the stale session before running the tool (e.g. it
      // restarted), so one retry on a fresh connection is safe.
      if (isSessionError(error) && !retriedAfterSessionError && !attempt.taskCreated) {
        console.info(`[MCP] Session for ${this.serverName} was lost; retrying ${toolName} on a new connection`);
        return this.callToolAttempt(toolName, args, options, true);
      }

      console.error(`Failed to call MCP tool ${toolName}:`, error);
      // Call failed, clear the tool cache
      this.cachedTools = null;
      throw error;
    }
  }

  /** Resolve a tool's declared `execution.taskSupport` from the (cached) tool list. */
  private async getToolTaskSupport(toolName: string): Promise<string | undefined> {
    try {
      const tools = await this.listTools();
      const tool = tools.find((entry) => entry.name === toolName) as
        { execution?: { taskSupport?: unknown } } | undefined;
      const taskSupport = tool?.execution?.taskSupport;
      return typeof taskSupport === "string" ? taskSupport : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Run a tool call with v2-native task augmentation (SEP-1686): when the
   * server advertises `tasks.requests.tools.call`, the call is sent with
   * task-creation params, the task is polled via `tasks/get` (broadcasting
   * `mcp:tool-call-progress` per poll), and the final result is fetched via
   * `tasks/result`. Returns null when the server does not support tasks so
   * callers fall back to the plain request.
   */
  private async callToolWithTaskAugmentation(
    toolName: string,
    args: Record<string, unknown>,
    toolCallId?: string,
    signal?: AbortSignal,
    attempt?: { taskCreated: boolean },
  ): Promise<ToolCallResult | null> {
    const client = this.client as unknown as {
      getServerCapabilities?: () => unknown;
      request?: (
        request: { method: string; params?: unknown },
        resultSchema?: unknown,
        options?: unknown,
      ) => Promise<unknown>;
      callTool?: (params: Record<string, unknown>) => Promise<unknown>;
    };
    if (!client?.getServerCapabilities || !client.request || !client.callTool) {
      return null;
    }

    const capabilities = client.getServerCapabilities() as
      | { tasks?: { requests?: { tools?: { call?: unknown } } } }
      | undefined;
    if (!capabilities?.tasks?.requests?.tools?.call) {
      return null;
    }
    // The server capability alone is not enough: each tool declares
    // `execution.taskSupport` (default "forbidden"), and task params must not
    // be sent to tools that do not opt in.
    const taskSupport = await this.getToolTaskSupport(toolName);
    if (taskSupport !== "optional" && taskSupport !== "required") {
      return null;
    }

    const created = (await client.request(
      {
        method: "tools/call",
        params: { name: toolName, arguments: args, task: {} },
      },
      TaskOrToolResultSchema,
      signal ? { signal } : undefined,
    )) as {
      task?: {
        taskId?: unknown;
        status?: unknown;
        statusMessage?: unknown;
        pollInterval?: unknown;
      };
      content?: unknown;
      isError?: unknown;
    };
    const taskId = typeof created?.task?.taskId === "string" ? created.task.taskId : null;
    if (!taskId) {
      // Server answered with a direct result despite task creation params.
      return created as unknown as ToolCallResult;
    }
    if (attempt) attempt.taskCreated = true;

    const TERMINAL = new Set(["completed", "failed", "cancelled"]);
    let settled = false;
    const broadcast = (status: string | null, statusMessage: string | null) => {
      if (settled) return;
      if (status && TERMINAL.has(status)) settled = true;
      this.ports.events.broadcast(MCP_EVENTS.TOOL_CALL_PROGRESS, {
        serverName: this.serverName,
        toolName,
        toolCallId: toolCallId ?? null,
        taskId,
        status,
        statusMessage,
      });
    };

    broadcast(
      typeof created.task?.status === "string" ? created.task.status : "working",
      typeof created.task?.statusMessage === "string" ? created.task.statusMessage : null,
    );

    const request = client.request.bind(client);
    let pollIntervalMs =
      typeof created.task?.pollInterval === "number" && created.task.pollInterval > 0
        ? created.task.pollInterval
        : TASK_POLL_INTERVAL_MS;
    const deadline = Date.now() + TASK_POLL_TIMEOUT_MS;
    let terminal: { status?: string; statusMessage?: string } | null = null;

    let cancelSent: Promise<void> | null = null;
    // Idempotent: STOP, the deadline and abort checks may all ask to cancel.
    const cancelTask = (): Promise<void> => {
      cancelSent ??= request({ method: "tasks/cancel", params: { taskId } }, CancelTaskResultSchema).then(
        () => undefined,
        (error: unknown) => console.warn(`[MCP] Failed to cancel task ${taskId} on ${this.serverName}:`, error),
      );
      return cancelSent;
    };
    // One listener for the whole task lifetime: STOP cancels the server task
    // even while tasks/get or tasks/result is in flight (or stalled).
    const onAbort = () => void cancelTask();
    signal?.addEventListener("abort", onAbort, { once: true });
    const throwIfAborted = async (): Promise<void> => {
      if (signal?.aborted) {
        await cancelTask();
        throw new Error(`Task ${taskId} was cancelled`);
      }
      if (this.client !== (client as unknown)) {
        throw new Error(`MCP server ${this.serverName} disconnected while task ${taskId} was running`);
      }
    };
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(done, ms);
        function done() {
          clearTimeout(timer);
          signal?.removeEventListener("abort", done);
          resolve();
        }
        signal?.addEventListener("abort", done, { once: true });
      });

    try {
      while (Date.now() < deadline) {
        await sleep(pollIntervalMs);
        await throwIfAborted();
        const status = (await request({ method: "tasks/get", params: { taskId } }, GetTaskResultSchema, {
          signal,
        })) as {
          status?: string;
          statusMessage?: string;
          pollInterval?: number;
        };
        broadcast(status?.status ?? null, status?.statusMessage ?? null);
        // `input_required`: the server has a pending request (e.g. an
        // elicitation) that it only delivers while `tasks/result` is open, so
        // stop polling and block on the result (SEP-1686).
        if (
          status?.status === "completed" ||
          status?.status === "failed" ||
          status?.status === "cancelled" ||
          status?.status === "input_required"
        ) {
          terminal = status;
          break;
        }
        if (typeof status?.pollInterval === "number" && status.pollInterval > 0) {
          pollIntervalMs = status.pollInterval;
        }
      }

      if (!terminal) {
        await cancelTask();
        throw new Error(`Task ${taskId} did not reach a terminal state within ${TASK_POLL_TIMEOUT_MS}ms`);
      }
      if (terminal.status === "failed") {
        throw new Error(terminal.statusMessage || `Task ${taskId} failed`);
      }
      if (terminal.status === "cancelled") {
        throw new Error(`Task ${taskId} was cancelled`);
      }

      const result = (await request({ method: "tasks/result", params: { taskId } }, CallToolResultSchema, {
        timeout: Math.max(deadline - Date.now(), TASK_POLL_INTERVAL_MS),
        signal,
      })) as ToolCallResult;
      // The polled status may have stopped at `input_required`; report the
      // final state so progress indicators settle.
      broadcast(result?.isError ? "failed" : "completed", null);
      return result ?? null;
    } catch (error) {
      // Every exit path (abort, disconnect, deadline, tasks/get or
      // tasks/result errors) settles the progress indicator exactly once.
      if (signal?.aborted) await cancelTask();
      broadcast(signal?.aborted ? "cancelled" : "failed", error instanceof Error ? error.message : null);
      throw error;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /**
   * What the server reported about itself at initialization: its
   * implementation info (name, title, version, website, raw `icons`) and the
   * usage instructions it sent for the model. Undefined until connected.
   */
  getServerInfo():
    | {
        name?: string;
        title?: string;
        version?: string;
        description?: string;
        websiteUrl?: string;
        icons?: unknown;
        instructions?: string;
      }
    | undefined {
    if (!this.client || !this.isConnected) {
      return undefined;
    }
    const implementation = this.client.getServerVersion() as Record<string, unknown> | undefined;
    const instructions = this.client.getInstructions();
    if (!implementation && !instructions) {
      return undefined;
    }
    return {
      name: optionalString(implementation, "name"),
      title: optionalString(implementation, "title"),
      version: optionalString(implementation, "version"),
      description: optionalString(implementation, "description"),
      websiteUrl: optionalString(implementation, "websiteUrl"),
      icons: implementation?.icons,
      instructions: typeof instructions === "string" && instructions.trim() ? instructions : undefined,
    };
  }

  // List available tools
  async listTools(): Promise<Tool[]> {
    // Check cache
    if (this.cachedTools !== null) {
      return this.cachedTools;
    }

    try {
      if (!this.isConnected) {
        await this.connect();
      }

      if (!this.client) {
        throw new Error(`MCP client ${this.serverName} not initialized`);
      }

      const response = await this.client.listTools();
      // Reset restart flag on successful call
      this.hasRestarted = false;

      // Check response format
      if (response && typeof response === "object" && "tools" in response) {
        const toolsArray = response.tools;
        if (Array.isArray(toolsArray)) {
          // Cache results
          this.cachedTools = toolsArray as Tool[];
          return this.cachedTools;
        }
      }
      throw new Error("Invalid tool response format");
    } catch (error) {
      // Check and handle session errors
      await this.checkAndHandleSessionError(error);

      // If the error indicates unsupported, cache an empty array
      if (isUnsupportedCapabilityError(error)) {
        console.info(`Server ${this.serverName} does not support listTools`);
        this.cachedTools = [];
        return this.cachedTools;
      } else {
        console.error(`Failed to list MCP tools:`, error);
        // Other errors occurred; do not clear cache (keep null) for retry next time
        throw error;
      }
    }
  }

  // List available prompts
  async listPrompts(): Promise<PromptListEntry[]> {
    // Check cache
    if (this.cachedPrompts !== null) {
      return this.cachedPrompts;
    }

    try {
      if (!this.isConnected) {
        await this.connect();
      }

      if (!this.client) {
        throw new Error(`MCP client ${this.serverName} not initialized`);
      }

      // SDK may not have a listPrompts method; use generic request
      const response = await this.client.listPrompts();

      // Reset restart flag on successful call
      this.hasRestarted = false;

      // Check response format
      if (response && typeof response === "object" && "prompts" in response) {
        const promptsArray = (response as { prompts: unknown }).prompts;
        // console.log('promptsArray', JSON.stringify(promptsArray, null, 2))
        if (Array.isArray(promptsArray)) {
          // Ensure each element conforms to the Prompt interface
          const validPrompts = promptsArray.map((p) => ({
            name: typeof p === "object" && p !== null && "name" in p ? String(p.name) : "unknown",
            title: optionalString(p, "title"),
            description: typeof p === "object" && p !== null && "description" in p ? String(p.description) : undefined,
            arguments: typeof p === "object" && p !== null && "arguments" in p ? p.arguments : undefined,
            files: typeof p === "object" && p !== null && "files" in p ? p.files : undefined,
            icons: typeof p === "object" && p !== null && "icons" in p && Array.isArray(p.icons) ? p.icons : undefined,
          })) as PromptListEntry[];
          // Cache results
          this.cachedPrompts = validPrompts;
          return this.cachedPrompts;
        }
      }
      throw new Error("Invalid prompt response format");
    } catch (error) {
      // Check and handle session errors
      await this.checkAndHandleSessionError(error);

      // If the error indicates unsupported, cache an empty array
      if (isUnsupportedCapabilityError(error)) {
        console.info(`Server ${this.serverName} does not support listPrompts`);
        this.cachedPrompts = [];
        return this.cachedPrompts;
      } else {
        console.error(`Failed to list MCP prompts:`, error);
        // Other errors occurred; do not clear cache (keep null) for retry next time
        throw error;
      }
    }
  }

  // Get a specific prompt
  async getPrompt(name: string, args?: Record<string, unknown>): Promise<Prompt> {
    try {
      if (!this.isConnected) {
        await this.connect();
      }

      if (!this.client) {
        throw new Error(`MCP client ${this.serverName} not initialized`);
      }

      const response = await this.client.getPrompt({
        name,
        arguments: (args as Record<string, string>) || {},
      });

      // Reset restart flag on successful call
      this.hasRestarted = false;

      // Check response format and convert to Prompt type
      if (response && typeof response === "object" && "messages" in response && Array.isArray(response.messages)) {
        return {
          id: name,
          name: name, // Get name from request parameters
          description: response.description || "",
          messages: response.messages as Array<{
            role: string;
            content: { text: string };
          }>,
        };
      }
      throw new Error("Invalid get prompt response format");
    } catch (error) {
      // Check and handle session errors
      await this.checkAndHandleSessionError(error);

      console.error(`Failed to get MCP prompt ${name}:`, error);
      // Get failed, clear prompt cache
      this.cachedPrompts = null;
      throw error;
    }
  }

  // List available resources
  async listResources(): Promise<ResourceListEntry[]> {
    // Check cache
    if (this.cachedResources !== null) {
      return this.cachedResources;
    }

    try {
      if (!this.isConnected) {
        await this.connect();
      }

      if (!this.client) {
        throw new Error(`MCP client ${this.serverName} not initialized`);
      }

      // SDK may not have a listResources method; use generic request
      const response = await this.client.listResources();

      // Reset restart flag on successful call
      this.hasRestarted = false;

      // Check response format
      if (response && typeof response === "object" && "resources" in response) {
        const resourcesArray = (response as { resources: unknown }).resources;
        if (Array.isArray(resourcesArray)) {
          // Ensure each element conforms to the ResourceListEntry interface
          const validResources = resourcesArray.map((r) => ({
            uri: typeof r === "object" && r !== null && "uri" in r ? String(r.uri) : "unknown",
            name: typeof r === "object" && r !== null && "name" in r ? String(r.name) : undefined,
            title: optionalString(r, "title"),
            description: optionalString(r, "description"),
            mimeType: optionalString(r, "mimeType"),
            icons: typeof r === "object" && r !== null && "icons" in r && Array.isArray(r.icons) ? r.icons : undefined,
          })) as ResourceListEntry[];
          // Cache results
          this.cachedResources = validResources;
          return this.cachedResources;
        }
      }
      throw new Error("Invalid resource list response format");
    } catch (error) {
      // Check and handle session errors
      await this.checkAndHandleSessionError(error);

      // If the error indicates unsupported, cache an empty array
      if (isUnsupportedCapabilityError(error)) {
        console.info(`Server ${this.serverName} does not support listResources`);
        this.cachedResources = [];
        return this.cachedResources;
      } else {
        console.error(`Failed to list MCP resources:`, error);
        // Other errors occurred; do not clear cache (keep null) for retry next time
        throw error;
      }
    }
  }

  /**
   * Best-effort `resources/templates/list` probe: servers without template
   * support are treated as "no templates", mirroring the other optional
   * capability probes.
   */
  async listResourceTemplates(): Promise<
    Array<{ uriTemplate: string; name?: string; title?: string; description?: string; mimeType?: string }>
  > {
    try {
      if (!this.isConnected) {
        await this.connect();
      }
      if (!this.client || typeof this.client.listResourceTemplates !== "function") {
        return [];
      }
      const response = await this.client.listResourceTemplates();
      const list = (response as { resourceTemplates?: unknown }).resourceTemplates;
      if (!Array.isArray(list)) {
        return [];
      }
      return list.map((template) => {
        const view = template as Record<string, unknown>;
        return {
          uriTemplate: typeof view.uriTemplate === "string" ? view.uriTemplate : "unknown",
          name: typeof view.name === "string" ? view.name : undefined,
          title: typeof view.title === "string" ? view.title : undefined,
          description: typeof view.description === "string" ? view.description : undefined,
          mimeType: typeof view.mimeType === "string" ? view.mimeType : undefined,
        };
      });
    } catch (error) {
      await this.checkAndHandleSessionError(error);
      if (isUnsupportedCapabilityError(error)) {
        return [];
      }
      console.warn(`[MCP] Failed to list resource templates for server ${this.serverName}:`, error);
      return [];
    }
  }

  /**
   * `completion/complete`: ask the server for argument completions for a
   * prompt or resource-template argument. Servers without completion support
   * return an empty value list.
   */
  async completeArgument(params: CompleteRequest["params"]): Promise<unknown> {
    try {
      if (!this.isConnected) {
        await this.connect();
      }
      if (!this.client || typeof this.client.complete !== "function") {
        return { completion: { values: [], total: 0, hasMore: false } };
      }
      return await this.client.complete(params);
    } catch (error) {
      await this.checkAndHandleSessionError(error);
      if (isUnsupportedCapabilityError(error)) {
        return { completion: { values: [], total: 0, hasMore: false } };
      }
      throw error;
    }
  }

  // Read resource
  async readResource(resourceUri: string): Promise<Resource> {
    try {
      if (!this.isConnected) {
        await this.connect();
      }

      if (!this.client) {
        throw new Error(`MCP client ${this.serverName} not initialized`);
      }

      // Use unknown as intermediate type for conversion
      const rawResource = await this.client.readResource({ uri: resourceUri });

      // Reset restart flag on successful call
      this.hasRestarted = false;

      // Manually construct Resource object
      const resource: Resource = {
        uri: resourceUri,
        text:
          typeof rawResource === "object" && rawResource !== null && "text" in rawResource
            ? String(rawResource["text"])
            : JSON.stringify(rawResource),
      };

      return resource;
    } catch (error) {
      // Check and handle session errors
      await this.checkAndHandleSessionError(error);

      console.error(`Failed to read MCP resource ${resourceUri}:`, error);
      // Read failed, clear resource cache
      this.cachedResources = null;
      throw error;
    }
  }
}

// Factory function to create MCP client
export async function createMcpClient(
  serverName: string,
  ports: McpHostPorts,
): Promise<McpClient> {
  // Get MCP server config from the host
  const servers = await ports.services.getMcpServers();

  // Get server config
  const serverConfig = servers[serverName];
  if (!serverConfig) {
    throw new Error(`MCP server ${serverName} not found in configuration`);
  }

  // Create and return MCP client, passing null as npmRegistry
  // Note: this function should only be used when directly creating client instances
  // Normally, creation should go through ServerManager to use the tested npm registry
  return new McpClient(serverName, serverConfig as unknown as Record<string, unknown>, ports, null);
}
