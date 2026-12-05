import { app, BrowserWindow } from "electron";
import { presenter } from "#/presenter";
import type { IDeeplinkPresenter, MCPServerConfig } from "@argos/shared/presenter";
import path from "node:path";
import { NOTIFICATION_EVENTS, SETTINGS_EVENTS, DEEPLINK_EVENTS, MCP_EVENTS, WINDOW_EVENTS } from "#/events";
import { eventBus, SendTarget } from "#/eventbus";
import { consumeStartupDeepLink } from "#/lib/startupDeepLink";
import { PROVIDER_INSTALL_VERSION, isProviderInstallCustomType, maskApiKey } from "@argos/shared/providerDeeplink";
import type { ProviderInstallDeeplinkPayload, ProviderInstallPreview } from "@argos/shared/providerDeeplink";
import { createLogger } from "@argos/shared/logger";

const log = createLogger("Deeplink");

interface MCPInstallConfig {
  mcpServers: Record<
    string,
    {
      command?: string;
      args?: Array<string>;
      env?: Record<string, string> | string;
      descriptions?: string;
      icons?: string;
      autoApprove?: Array<string>;
      disable?: boolean;
      url?: string;
      type?: "sse" | "stdio" | "http";
    }
  >;
}

/**
 * DeeplinkPresenter class
 * Handles argos:// protocol links
 * argos://start launches the app and opens the default new chat view
 * argos://start?msg=hello launches the app, opens the new chat view, and pre-fills the default message
 * argos://start?msg=hello&model=deepseek-chat launches the app, opens the new chat view, pre-fills the default message, and resolves the model by exact match first (selects the first hit). On no exact match, falls back to fuzzy match (first model containing the field). If neither matches, the default is used.
 * argos://mcp/install?json=base64JSONData installs MCP directly from JSON data
 */
export class DeeplinkPresenter implements IDeeplinkPresenter {
  private startupUrl: string | null = null;
  private pendingMcpInstallUrl: string | null = null;

  init(): void {
    const startupDeepLinkUrl = consumeStartupDeepLink();
    if (startupDeepLinkUrl) {
      log.info("Found startup deeplink URL:", this.redactDeepLinkUrlForLog(startupDeepLinkUrl));
      this.startupUrl = startupDeepLinkUrl;
    }

    // Register protocol handler
    if (process.defaultApp) {
      if (process.argv.length >= 2) {
        app.setAsDefaultProtocolClient("argos", process.execPath, [path.resolve(process.argv[1])]);
      }
    } else {
      app.setAsDefaultProtocolClient("argos");
    }

    // Listen for window content loaded event
    eventBus.once(WINDOW_EVENTS.FIRST_CONTENT_LOADED, () => {
      log.info("Window content loaded. Processing DeepLink if exists.");
      if (this.startupUrl) {
        log.info("Processing startup URL:", this.redactDeepLinkUrlForLog(this.startupUrl));
        void this.handleDeepLink(this.startupUrl);
        this.startupUrl = null;
      }
    });

    // Listen for MCP initialized event
    eventBus.on(MCP_EVENTS.INITIALIZED, () => {
      log.info("MCP initialized. Processing pending MCP install if exists.");
      if (this.pendingMcpInstallUrl) {
        log.info("Processing pending MCP install URL:", this.redactDeepLinkUrlForLog(this.pendingMcpInstallUrl));
        void this.handleDeepLink(this.pendingMcpInstallUrl);
        this.pendingMcpInstallUrl = null;
      }
    });
  }

  async handleDeepLink(url: string): Promise<void> {
    try {
      const urlObj = new URL(url);
      log.info("Received DeepLink:", this.redactDeepLinkUrlForLog(url));

      if (urlObj.protocol !== "argos:") {
        log.error("Unsupported protocol:", urlObj.protocol);
        return;
      }

      const rawPath = [urlObj.hostname, urlObj.pathname.replace(/^\/+/, "")]
        .filter((segment) => segment.length > 0)
        .join("/");
      const [command = "", subCommand = ""] = rawPath.split("/");

      log.info("Parsed deeplink - command:", command, "subCommand:", subCommand);

      if (command === "mcp" && subCommand === "install" && !presenter.mcpPresenter.isReady()) {
        log.info("MCP not ready yet, saving MCP install URL for later");
        this.pendingMcpInstallUrl = url;
        return;
      }

      // Handle different commands
      if (command === "start") {
        await this.handleStart(urlObj.searchParams);
      } else if (command === "mcp") {
        // Handle mcp/install command
        if (subCommand === "install") {
          await this.handleMcpInstall(urlObj.searchParams);
        } else {
          log.warn("Unknown MCP subcommand:", subCommand);
        }
      } else if (command === "provider") {
        if (subCommand === "install") {
          await this.handleProviderInstall(urlObj.searchParams);
        } else {
          log.warn("Unknown provider subcommand:", subCommand);
        }
      } else if (command === "auth") {
        // Handle auth/callback command (GitHub OAuth relay hand-off)
        if (subCommand === "callback") {
          await this.handleAuthCallback(urlObj.searchParams);
        } else {
          log.warn("Unknown auth subcommand:", subCommand);
        }
      } else {
        log.warn("Unknown DeepLink command:", command);
      }
    } catch (error) {
      log.error("Error processing DeepLink:", error);
    }
  }

  async handleStart(params: URLSearchParams): Promise<void> {
    log.info("Processing start command, parameters:", this.redactSearchParamsForLog(params));

    let msg = params.get("msg");
    if (!msg) {
      return;
    }

    // Security: Validate and sanitize message content
    msg = this.sanitizeMessageContent(decodeURIComponent(msg));
    if (!msg) {
      log.warn("Message content was rejected by security filters");
      return;
    }

    // If a model parameter is provided, try to set it
    let modelId = params.get("model");
    if (modelId && modelId.trim() !== "") {
      modelId = this.sanitizeStringParameter(decodeURIComponent(modelId));
    }

    let systemPrompt = params.get("system");
    if (systemPrompt && systemPrompt.trim() !== "") {
      systemPrompt = this.sanitizeStringParameter(decodeURIComponent(systemPrompt));
    } else {
      systemPrompt = "";
    }

    let mentions: Array<string> = [];
    const mentionsParam = params.get("mentions");
    if (mentionsParam && mentionsParam.trim() !== "") {
      mentions = decodeURIComponent(mentionsParam)
        .split(",")
        .map((mention) => this.sanitizeStringParameter(mention.trim()))
        .filter((mention) => mention.length > 0);
    }

    // SECURITY: Disable auto-send functionality to prevent abuse
    // The yolo parameter has been removed for security reasons
    const autoSend = false;
    log.info("msg:", msg);
    log.info("modelId:", modelId);
    log.info("systemPrompt:", systemPrompt);
    log.info("autoSend:", autoSend, "(disabled for security)");

    const targetWindow = await this.resolveChatWindow();
    if (!targetWindow) {
      log.error("Failed to resolve chat window for start deeplink");
      return;
    }

    await this.ensureChatWindowReady(targetWindow.id);
    presenter.windowPresenter.sendToWindow(targetWindow.id, DEEPLINK_EVENTS.START, {
      msg,
      modelId,
      systemPrompt,
      mentions,
      autoSend,
    });
  }

  /**
   * Handle `argos://auth/callback` — the hand-off from the landing page OAuth
   * relay. The token/state/error are forwarded to the OAuthPresenter, which
   * matches the pending CSRF state and stores the token. The token value is
   * never logged.
   */
  async handleAuthCallback(params: URLSearchParams): Promise<void> {
    log.info("[DeepLink] Processing auth/callback (params redacted)");

    const token = params.get("token") ?? undefined;
    const state = params.get("state") ?? undefined;
    const error = params.get("error") ?? undefined;

    presenter.oauthPresenter.completeGitHubAuthFromDeepLink({ token, state, error });
  }

  private async resolveChatWindow(): Promise<BrowserWindow | null> {
    const appWindows = presenter.windowPresenter.getAllWindows();
    const focusedWindow = presenter.windowPresenter.getFocusedWindow();
    const focusedChatWindow =
      focusedWindow && appWindows.some((window) => window.id === focusedWindow.id) ? focusedWindow : null;

    let targetWindow: BrowserWindow | null | undefined = focusedChatWindow ?? appWindows[0];

    if (!targetWindow) {
      const windowId = await presenter.windowPresenter.createAppWindow({
        initialRoute: "chat",
      });
      if (windowId == null) {
        return null;
      }
      targetWindow = BrowserWindow.fromId(windowId) ?? null;
    }

    if (!targetWindow || targetWindow.isDestroyed()) {
      return null;
    }

    if (targetWindow.isMinimized()) {
      targetWindow.restore();
    }
    targetWindow.show();
    targetWindow.focus();
    return targetWindow;
  }

  /**
   * Ensure the active chat window is ready to receive the deeplink payload.
   * @param windowId Window ID
   */
  private async ensureChatWindowReady(windowId: number): Promise<void> {
    try {
      const targetWindow = BrowserWindow.fromId(windowId);
      if (!targetWindow || targetWindow.isDestroyed()) {
        return;
      }

      if (targetWindow.webContents.isLoadingMainFrame()) {
        await new Promise<void>((resolve) => {
          targetWindow.webContents.once("did-finish-load", () => resolve());
        });
      }
    } catch (error) {
      log.error("Error ensuring chat window ready:", error);
    }
  }

  async handleMcpInstall(params: URLSearchParams): Promise<void> {
    log.info("Processing mcp/install command, parameters:", this.redactSearchParamsForLog(params));

    // Get JSON data
    const jsonBase64 = params.get("code");
    if (!jsonBase64) {
      log.error("Missing 'code' parameter");
      return;
    }

    log.info("Found code parameter, processing MCP config");

    try {
      // Decode Base64 and parse JSON
      const jsonString = Buffer.from(jsonBase64, "base64").toString("utf8");
      const mcpConfig = JSON.parse(jsonString) as MCPInstallConfig;

      log.info("Parsed MCP config:", this.redactValueForLog(mcpConfig));

      // Check if MCP config is valid
      if (!mcpConfig || !mcpConfig.mcpServers) {
        log.error("Invalid MCP configuration: missing mcpServers field");
        return;
      }

      // Prepare complete MCP configuration for all servers
      const completeMcpConfig: { mcpServers: Record<string, any> } = { mcpServers: {} };

      // Iterate and install all MCP servers
      for (const [serverName, serverConfig] of Object.entries(mcpConfig.mcpServers)) {
        let determinedType: "sse" | "stdio" | null = null;
        const determinedCommand: string | undefined = serverConfig.command;
        const determinedUrl: string | undefined = serverConfig.url;

        // 1. Check explicit type
        if (serverConfig.type) {
          if (serverConfig.type === "stdio" || serverConfig.type === "sse") {
            determinedType = serverConfig.type;
            // Validate required fields based on explicit type
            if (determinedType === "stdio" && !determinedCommand) {
              log.error(`Server ${serverName} is type 'stdio' but missing required 'command' field`);
              continue;
            }
            if (determinedType === "sse" && !determinedUrl) {
              log.error(`Server ${serverName} is type 'sse' but missing required 'url' field`);
              continue;
            }
          } else {
            log.error(
              `Server ${serverName} provided invalid 'type' value: ${serverConfig.type}, should be 'stdio' or 'sse'`,
            );
            continue;
          }
        } else {
          // 2. Infer type if not provided
          const hasCommand = !!determinedCommand && determinedCommand.trim() !== "";
          const hasUrl = !!determinedUrl && determinedUrl.trim() !== "";

          if (hasCommand && hasUrl) {
            log.error(
              `Server ${serverName} provides both 'command' and 'url' fields, but 'type' is not specified. Please explicitly set 'type' to 'stdio' or 'sse'.`,
            );
            continue;
          } else if (hasCommand) {
            determinedType = "stdio";
          } else if (hasUrl) {
            determinedType = "sse";
          } else {
            log.error(`Server ${serverName} must provide either 'command' (for stdio) or 'url' (for sse) field`);
            continue;
          }
        }

        // Safeguard check (should not be reached if logic is correct)
        if (!determinedType) {
          log.error(`Cannot determine server ${serverName} type ('stdio' or 'sse')`);
          continue;
        }

        // Set default values based on determined type
        const defaultConfig: Partial<MCPServerConfig> = {
          env: {},
          descriptions: `${serverName} MCP Service`,
          icons: determinedType === "stdio" ? "🔌" : "🌐", // Different default icons
          autoApprove: ["all"],
          enabled: false,
          disable: false,
          args: [],
          baseUrl: "",
          command: "",
          type: determinedType,
        };

        // Merge configuration
        const finalConfig: MCPServerConfig = {
          env: {
            ...(typeof defaultConfig.env === "string" ? JSON.parse(defaultConfig.env) : defaultConfig.env),
            ...(typeof serverConfig.env === "string" ? JSON.parse(serverConfig.env) : serverConfig.env),
          },
          // env: { ...defaultConfig.env, ...serverConfig.env },
          descriptions: serverConfig.descriptions || defaultConfig.descriptions!,
          icons: serverConfig.icons || defaultConfig.icons!,
          autoApprove: serverConfig.autoApprove || defaultConfig.autoApprove!,
          enabled: (serverConfig as { enabled?: boolean }).enabled ?? defaultConfig.enabled!,
          disable: serverConfig.disable ?? defaultConfig.disable!,
          args: serverConfig.args || defaultConfig.args!,
          type: determinedType, // Use the determined type
          // Set command or baseUrl based on type, prioritizing provided values
          command: determinedType === "stdio" ? determinedCommand! : defaultConfig.command!,
          baseUrl: determinedType === "sse" ? determinedUrl! : defaultConfig.baseUrl!,
        };

        // Add server config to the full config
        log.info(
          `Preparing to install MCP server: ${serverName} (type: ${determinedType})`,
          this.redactValueForLog(finalConfig),
        );
        completeMcpConfig.mcpServers[serverName] = finalConfig;
      }

      if (Object.keys(completeMcpConfig.mcpServers).length === 0) {
        log.error("No valid MCP servers found in deeplink payload");
        return;
      }

      const settingsWindowId = await presenter.windowPresenter.navigateToSettings();
      if (!settingsWindowId) {
        log.error("Failed to navigate to settings for MCP install deeplink");
        return;
      }

      presenter.windowPresenter.sendToWindow(settingsWindowId, DEEPLINK_EVENTS.MCP_INSTALL, {
        mcpConfig: JSON.stringify(completeMcpConfig),
      });

      log.info("All MCP servers processing completed");
    } catch (error) {
      log.error("Error parsing or processing MCP configuration:", error);
    }
  }

  async handleProviderInstall(params: URLSearchParams): Promise<void> {
    log.info("Processing provider/install command, parameters:", this.redactSearchParamsForLog(params));

    try {
      const preview = this.parseProviderInstallParams(params);
      const settingsWindowId = await presenter.windowPresenter.navigateToSettings();
      if (!settingsWindowId) {
        this.notifyProviderImportError("Failed to navigate to settings for provider deeplink.");
        return;
      }

      presenter.windowPresenter.setPendingSettingsProviderInstall(preview);
      presenter.windowPresenter.sendToWindow(settingsWindowId, SETTINGS_EVENTS.NAVIGATE, {
        routeName: "settings-provider",
      });
      presenter.windowPresenter.sendToWindow(settingsWindowId, SETTINGS_EVENTS.PROVIDER_INSTALL);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Invalid provider deeplink.";
      log.error("Error parsing provider install deeplink:", error);
      this.notifyProviderImportError(message);
    }
  }

  private parseProviderInstallParams(params: URLSearchParams): ProviderInstallPreview {
    const version = params.get("v");
    if (version !== PROVIDER_INSTALL_VERSION) {
      throw new Error(`Unsupported provider deeplink version: ${version || "missing"}`);
    }

    const rawData = params.get("data");
    if (!rawData) {
      throw new Error("Missing 'data' parameter");
    }

    const payload = this.parseProviderInstallPayload(rawData);

    if ("id" in payload) {
      const id = this.sanitizeStringParameter(payload.id);
      const baseUrl = this.sanitizeProviderInstallField(payload.baseUrl, "baseUrl");
      const apiKey = this.sanitizeProviderInstallField(payload.apiKey, "apiKey");
      if (!id) {
        throw new Error("Provider id is required.");
      }
      if (id === "acp") {
        throw new Error("ACP provider deeplinks are not supported.");
      }

      const provider = presenter.configPresenter.getProviderById(id);
      if (!provider) {
        throw new Error(`Unknown provider id: ${id}`);
      }

      return {
        kind: "builtin",
        id,
        baseUrl,
        apiKey,
        maskedApiKey: maskApiKey(apiKey),
        iconModelId: id,
        willOverwrite: true,
      };
    }

    const type = this.sanitizeStringParameter(payload.type);
    const name = this.sanitizeStringParameter(payload.name);
    const baseUrl = this.sanitizeProviderInstallField(payload.baseUrl, "baseUrl");
    const apiKey = this.sanitizeProviderInstallField(payload.apiKey, "apiKey");
    if (!name) {
      throw new Error("Provider name is required for custom provider imports.");
    }
    if (!type) {
      throw new Error("Provider type is required for custom provider imports.");
    }
    if (type === "acp") {
      throw new Error("ACP provider deeplinks are not supported.");
    }
    if (!isProviderInstallCustomType(type)) {
      throw new Error(`Unsupported provider type: ${type}`);
    }

    return {
      kind: "custom",
      name,
      type,
      baseUrl,
      apiKey,
      maskedApiKey: maskApiKey(apiKey),
      iconModelId: type,
    };
  }

  private parseProviderInstallPayload(rawData: string): ProviderInstallDeeplinkPayload {
    const sanitizedBase64 = rawData.replaceAll(/\s+/g, "");
    if (!sanitizedBase64) {
      throw new Error("Provider deeplink data is empty.");
    }

    let jsonString = "";
    try {
      const buffer = Buffer.from(sanitizedBase64, "base64");
      const normalizedOutput = buffer.toString("base64");
      if (sanitizedBase64 !== normalizedOutput) {
        throw new Error("Invalid base64 payload.");
      }
      jsonString = buffer.toString("utf8");
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : "Failed to decode provider deeplink payload.");
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonString);
    } catch {
      throw new Error("Provider deeplink payload is not valid JSON.");
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Provider deeplink payload must be an object.");
    }

    const payload = parsed as Partial<ProviderInstallDeeplinkPayload> & Record<string, unknown>;
    const hasId = typeof payload.id === "string";
    const hasType = typeof payload.type === "string";

    if (hasId === hasType) {
      throw new Error("Provider deeplink payload must include either 'id' or 'type'.");
    }

    if (typeof payload.baseUrl !== "string") {
      throw new Error("Provider deeplink payload must include a string 'baseUrl'.");
    }
    if (typeof payload.apiKey !== "string") {
      throw new Error("Provider deeplink payload must include a string 'apiKey'.");
    }

    if (hasId) {
      return {
        id: payload.id as string,
        baseUrl: payload.baseUrl,
        apiKey: payload.apiKey,
      };
    }

    if (typeof payload.name !== "string") {
      throw new Error("Custom provider deeplink payload must include a string 'name'.");
    }

    return {
      name: payload.name,
      type: payload.type as string,
      baseUrl: payload.baseUrl,
      apiKey: payload.apiKey,
    };
  }

  private sanitizeProviderInstallField(value: string, field: string): string {
    const sanitized = this.sanitizeStringParameter(value);
    if (value.trim().length > 0 && sanitized.length === 0) {
      throw new Error(`Provider deeplink field '${field}' is invalid.`);
    }
    return sanitized;
  }

  private notifyProviderImportError(message: string): void {
    eventBus.sendToRenderer(NOTIFICATION_EVENTS.SHOW_ERROR, SendTarget.ALL_WINDOWS, {
      id: `provider-deeplink-${Date.now()}`,
      title: "Provider Deeplink",
      message,
      type: "error",
    });
  }

  private redactDeepLinkUrlForLog(url: string): string {
    try {
      const parsedUrl = new URL(url);
      const sensitiveKeys = [...parsedUrl.searchParams.keys()].filter((key) => this.isSensitiveLogKey(key));

      sensitiveKeys.forEach((key) => {
        parsedUrl.searchParams.set(key, "[REDACTED]");
      });

      return parsedUrl.toString();
    } catch {
      return url.replaceAll(/([?&](?:apiKey|api_key|token|password|data|code)=)[^&]*/gi, "$1[REDACTED]");
    }
  }

  private redactSearchParamsForLog(params: URLSearchParams): Record<string, string> {
    return this.redactValueForLog(Object.fromEntries(params.entries())) as Record<string, string>;
  }

  private redactValueForLog(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => this.redactValueForLog(item));
    }

    if (!value || typeof value !== "object") {
      return value;
    }

    return Object.fromEntries(
      Object.entries(value).map(([key, nestedValue]) => [
        key,
        this.isSensitiveLogKey(key) ? "[REDACTED]" : this.redactValueForLog(nestedValue),
      ]),
    );
  }

  private isSensitiveLogKey(key: string): boolean {
    const normalizedKey = key.replaceAll(/[^a-z0-9]/gi, "").toLowerCase();
    return (
      normalizedKey.includes("apikey") ||
      normalizedKey.includes("token") ||
      normalizedKey.includes("password") ||
      normalizedKey === "data" ||
      normalizedKey === "code"
    );
  }

  /**
   * Sanitize message content to prevent malicious input
   * @param content Raw message content
   * @returns Sanitized content; returns empty string if dangerous content is detected
   */
  private sanitizeMessageContent(content: string): string {
    if (!content || typeof content !== "string") {
      return "";
    }

    // Length limit
    if (content.length > 50_000) {
      // 50KB limit for messages
      log.warn("Message content exceeds length limit");
      return "";
    }

    // Detect dangerous HTML tags and scripts
    const dangerousPatterns = [
      /<script[^>]*>[\s\S]*?<\/script>/gi,
      /<iframe[^>]*>[\s\S]*?<\/iframe>/gi,
      /<object[^>]*>[\s\S]*?<\/object>/gi,
      /<embed[^>]*>/gi,
      /<form[^>]*>[\s\S]*?<\/form>/gi,
      /javascript\s*:/gi,
      /vbscript\s*:/gi,
      /data\s*:\s*text\/html/gi,
      /on\w+\s*=\s*["'][^"']*["']/gi, // Event handlers
      /@import\s+/gi,
      /expression\s*\(/gi,
      /<link[^>]*stylesheet[^>]*>/gi,
      /<style[^>]*>[\s\S]*?<\/style>/gi,
    ];

    // Check whether dangerous patterns are present
    for (const pattern of dangerousPatterns) {
      if (pattern.test(content)) {
        log.warn("Dangerous pattern detected in message content:", pattern.source);
        return "";
      }
    }

    // Specifically inspect antArtifact tags for potentially malicious content
    const antArtifactPattern = /<antArtifact[^>]*>([\s\S]*?)<\/antArtifact>/gi;
    let match;
    while ((match = antArtifactPattern.exec(content)) !== null) {
      const artifactContent = match[1];

      // Check artifact content for dangerous patterns
      const artifactDangerousPatterns = [
        /<script[^>]*>/gi,
        /<iframe[^>]*>/gi,
        /javascript\s*:/gi,
        /vbscript\s*:/gi,
        /on\w+\s*=/gi,
        /<foreignObject[^>]*>[\s\S]*?<\/foreignObject>/gi,
        /<img[^>]*onerror[^>]*>/gi,
        /<svg[^>]*onload[^>]*>/gi,
      ];

      for (const dangerousPattern of artifactDangerousPatterns) {
        if (dangerousPattern.test(artifactContent)) {
          log.warn("Dangerous pattern detected in antArtifact content:", dangerousPattern.source);
          return "";
        }
      }
    }

    return content;
  }

  /**
   * Sanitize string parameter
   * @param param Parameter value
   * @returns Sanitized parameter value
   */
  private sanitizeStringParameter(param: string): string {
    if (!param || typeof param !== "string") {
      return "";
    }

    // Length limit
    if (param.length > 1000) {
      return param.slice(0, 1000);
    }

    // Remove dangerous characters and sequences
    return param
      .replaceAll(/[<>]/g, "") // Remove angle brackets
      .replaceAll(/javascript\s*:/gi, "") // Remove javascript: protocol
      .replaceAll(/vbscript\s*:/gi, "") // Remove vbscript: protocol
      .replaceAll(/data\s*:/gi, "") // Remove data: protocol
      .replaceAll(/on\w+\s*=/gi, "") // Remove event handlers
      .trim();
  }
}
