import readline from "node:readline";
import os from "node:os";
import { decideToolCall } from "./readOnlyCommand";
import { restrictedReadBlock, skillReadRoots } from "./restrictedReads";
import {
  createAgentSession,
  createCodemodeExtension,
  createPowerShellTool,
  DefaultResourceLoader,
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type {
  AgentSession,
  AgentSessionEvent,
  ExtensionUIContext,
  InlineExtension,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { unsafe } from "@earendil-works/pi-schema";
import { bedrockProviderModule } from "@earendil-works/pi-ai/bedrock-provider";
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { setBedrockProviderModule } from "@earendil-works/pi-ai/compat";
// Codemode's QuickJS VM. Bun embeds a `type: "file"` import in the compiled
// worker and evaluates it to a readable path; pi's own Bun entry hands that
// path to pi the same way. `setEmbeddedQuickJSWasmPath` lives in pi's
// config module, which the package does not export, so it is imported by path.
import quickjsWasmPath from "quickjs-wasi/quickjs.wasm" with { type: "file" };
import { setEmbeddedQuickJSWasmPath } from "../../node_modules/@earendil-works/pi-coding-agent/dist/config.js";
import { createArgosOrchestratorExtension } from "@argos/pi-orchestrator-extension";
import type { PiWorkerCommand, PiWorkerEvent, PiWorkerInit } from "./piWorkerProtocol";

setEmbeddedQuickJSWasmPath(quickjsWasmPath);
registerBunOAuthFlows();
setBedrockProviderModule(bedrockProviderModule);

declare const __DAEMON_VERSION__: string | undefined;

if (process.argv.includes("--version")) {
  process.stdout.write(`${typeof __DAEMON_VERSION__ === "string" ? __DAEMON_VERSION__ : "development"}\n`);
  process.exit(0);
}

let session: AgentSession | undefined;
let init: PiWorkerInit | undefined;
let activeCommandId: string | undefined;
/** Timestamp (ms) of the last assistant message that completed streaming; used to compute thinking time. */
let lastAssistantTimestamp: number | undefined;
/** Why the command's latest model call failed; a retry that works clears it. */
let lastAssistantError: string | undefined;
const pending = new Map<string, { resolve: (value: any) => void; reject: (error: Error) => void }>();
// Pi includes assistant, tool, and standalone extension usage in session-wide totals.
function readSessionUsage(current: AgentSession) {
  const { tokens, cost } = current.getSessionStats();
  return {
    input: tokens.input,
    output: tokens.output,
    cacheRead: tokens.cacheRead,
    cacheWrite: tokens.cacheWrite,
    cost: cost ?? 0,
  };
}

let usageBaseline: ReturnType<typeof readSessionUsage> | undefined;

function emit(event: PiWorkerEvent): void {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

function request<T>(event: PiWorkerEvent & { id: string }): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    pending.set(event.id, { resolve, reject });
    emit(event);
  });
}

function diagnostic(error: unknown, source: string): void {
  emit({
    type: "diagnostic",
    diagnostic: {
      severity: "error",
      source,
      message: error instanceof Error ? error.message : String(error),
    },
  });
}

function apiFor(value: string): any {
  const aliases: Record<string, string> = {
    anthropic: "anthropic-messages",
    gemini: "google-generative-ai",
    google: "google-generative-ai",
    vertex: "google-vertex",
    "aws-bedrock": "bedrock-converse-stream",
    bedrock: "bedrock-converse-stream",
    azure: "azure-openai-responses",
    "openai-responses": "openai-responses",
    openai_responses: "openai-responses",
  };
  return aliases[value] ?? "openai-completions";
}

function createHostExtension(config: PiWorkerInit, skillRoots: () => Array<string>): InlineExtension {
  return {
    name: "argos-host",
    factory: (pi) => {
      // Plan / Manual / Auto / Bypass after Pine (see decideToolCall).
      const policy = {
        planMode: config.planMode === true,
        restricted: config.restricted === true,
        permissionMode: config.permissionMode,
        manualApproval: config.manualApproval === true,
        cwd: config.cwd,
        home: os.homedir(),
      };
      pi.on("tool_call", async (event) => {
        const decision = decideToolCall(policy, event.toolName, event.input);
        if (decision.action === "allow") {
          const reason = policy.restricted
            ? await restrictedReadBlock(event.toolName, event.input, config.cwd, skillRoots())
            : undefined;
          return reason ? { block: true, reason } : undefined;
        }
        if (decision.action === "block") {
          return { block: true, reason: decision.reason };
        }
        const granted = await request<boolean>({
          type: "permissionRequest",
          id: crypto.randomUUID(),
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          input: event.input,
          ...(decision.reason && { reason: decision.reason }),
        });
        if (!granted) {
          return { block: true, reason: "Denied by the user", terminate: true };
        }
      });
    },
  };
}

function createMcpTools(config: PiWorkerInit): Array<ToolDefinition> {
  return config.tools.map((tool) =>
    defineTool({
      name: tool.function.name,
      label: tool.function.name,
      description: tool.function.description,
      parameters: unsafe(tool.function.parameters),
      ...(tool.source !== "agent" && {
        namespace: {
          name: `mcp__${tool.server.name}`,
          aliases: [tool.server.name],
          description: tool.server.description,
        },
      }),
      execute: async (toolCallId, input) => {
        const response = await request<any>({
          type: "mcpRequest",
          id: crypto.randomUUID(),
          toolCallId,
          toolName: tool.function.name,
          input: input as Record<string, unknown>,
        });
        const raw = response?.content;
        const content = Array.isArray(raw)
          ? raw.map((item: any) =>
              item?.type === "image"
                ? { type: "image" as const, data: item.data, mimeType: item.mimeType }
                : { type: "text" as const, text: item?.text ?? JSON.stringify(item) },
            )
          : [{ type: "text" as const, text: typeof raw === "string" ? raw : JSON.stringify(raw ?? response) }];
        return { content, details: response, isError: Boolean(response?.isError) };
      },
    }),
  );
}

function unsupported(method: string): never {
  throw new Error(`Pi extension UI method '${method}' requires the terminal UI and is not supported by Argos.`);
}

function createUiContext(): ExtensionUIContext {
  const dialog = (method: "select" | "confirm" | "input" | "editor", title: string, rest: any = {}) =>
    request<any>({ type: "uiRequest", id: crypto.randomUUID(), method, title, ...rest });
  return {
    select: (title, options) => dialog("select", title, { options }),
    confirm: (title, message) => dialog("confirm", title, { message }),
    input: (title, placeholder) => dialog("input", title, { message: placeholder }),
    editor: (title, prefill) => dialog("editor", title, { message: prefill }),
    notify: (message, level = "info") => emit({ type: "notification", level, message }),
    setStatus: () => {},
    setWorkingMessage: () => {},
    setWorkingVisible: () => {},
    setWorkingIndicator: () => {},
    setHiddenThinkingLabel: () => {},
    setTitle: () => {},
    getEditorText: () => "",
    setEditorText: () => {},
    pasteToEditor: () => {},
    onTerminalInput: () => () => {},
    setWidget: () => unsupported("setWidget"),
    setFooter: () => unsupported("setFooter"),
    setHeader: () => unsupported("setHeader"),
    custom: () => Promise.reject(new Error("Pi custom TUI components are not supported by Argos.")),
    addAutocompleteProvider: () => {},
    setEditorComponent: () => unsupported("setEditorComponent"),
    getEditorComponent: () => undefined,
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false, error: "Themes are rendered by Argos." }),
    getToolsExpanded: () => true,
    setToolsExpanded: () => {},
    get theme(): any {
      return undefined;
    },
  } as ExtensionUIContext;
}

function handleSessionEvent(event: AgentSessionEvent): void {
  switch (event.type) {
    case "message_update": {
      const part = event.assistantMessageEvent;
      if (part.type === "text_delta") {
        emit({ type: "delta", kind: "text", text: part.delta });
      }
      if (part.type === "thinking_delta") {
        emit({ type: "delta", kind: "thinking", text: part.delta });
      }
      if (part.type === "thinking_start") {
        emit({ type: "thinkingStart" });
      }
      if (part.type === "thinking_end") {
        emit({ type: "thinkingEnd" });
      }
      break;
    }
    case "tool_execution_start":
      emit({ type: "toolStart", toolCallId: event.toolCallId, toolName: event.toolName, input: event.args });
      break;
    case "tool_execution_update":
      emit({
        type: "toolUpdate",
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        partialResult: event.partialResult,
      });
      break;
    case "tool_execution_end":
      emit({
        type: "toolEnd",
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        result: event.result,
        isError: event.isError,
      });
      break;
    case "bash_execution_update":
      emit({ type: "bashUpdate", toolCallId: event.id, delta: event.delta });
      break;
    case "queue_update":
      emit({ type: "queue", steering: event.steering, followUp: event.followUp });
      break;
    case "compaction_start":
      emit({ type: "compaction", phase: "start", reason: event.reason });
      break;
    case "compaction_end": {
      // A failed/aborted compaction is its own phase so the daemon can surface
      // it (session status) instead of silently continuing
      // (docs/features/pi-0843-adoptions).
      const failed = Boolean(event.errorMessage) || event.aborted;
      emit({
        type: "compaction",
        phase: failed ? "failed" : "end",
        reason: event.reason,
        error: event.errorMessage,
        aborted: event.aborted,
        willRetry: event.willRetry,
      });
      break;
    }
    case "auto_retry_start":
      emit({ type: "retry", phase: "start", attempt: event.attempt, error: event.errorMessage });
      break;
    case "auto_retry_end":
      emit({ type: "retry", phase: "end", attempt: event.attempt, error: event.finalError });
      break;
    case "message_end": {
      const msg = event.message;
      if (msg && msg.role === "assistant" && typeof msg.timestamp === "number") {
        lastAssistantTimestamp = msg.timestamp;
      }
      if (msg?.role === "assistant") {
        lastAssistantError =
          msg.stopReason === "error" ? msg.errorMessage?.trim() || "The model request failed." : undefined;
      }
      break;
    }
    case "agent_settled": {
      // Emit usage BEFORE settled: the daemon persists usage from the settled
      // handler, which runs synchronously when the settled event arrives.
      if (session) {
        try {
          const stats = readSessionUsage(session);
          const previous = usageBaseline ?? stats;
          usageBaseline = stats;
          const input = stats.input - previous.input;
          const output = stats.output - previous.output;
          const cacheRead = stats.cacheRead - previous.cacheRead;
          const cacheWrite = stats.cacheWrite - previous.cacheWrite;
          const cost = stats.cost - previous.cost;
          // A resumed session may reset counters; only emit meaningful deltas.
          if (input + output + cacheRead + cacheWrite + cost > 0) {
            emit({
              type: "usage",
              id: activeCommandId,
              usage: {
                input: Math.max(0, input),
                output: Math.max(0, output),
                cacheRead: Math.max(0, cacheRead),
                cacheWrite: Math.max(0, cacheWrite),
                total: Math.max(0, input + output + cacheRead + cacheWrite),
                cost: Math.max(0, cost),
              },
            });
          }
        } catch (error) {
          diagnostic(error, "usage");
        }
      }
      emit({
        type: "settled",
        id: activeCommandId,
        sessionFile: session?.sessionFile,
        messageTimestamp: lastAssistantTimestamp,
        ...(lastAssistantError && { error: lastAssistantError }),
      });
      lastAssistantTimestamp = undefined;
      lastAssistantError = undefined;
      activeCommandId = undefined;
      break;
    }
  }
}

async function initialize(config: PiWorkerInit): Promise<void> {
  init = config;
  // Codemode can run any callable tool from a script; read-only runs never get it.
  const codemode = config.codemode && !config.planMode && !config.restricted ? config.codemode : undefined;
  const settingsManager = SettingsManager.create(config.cwd, config.agentDir);
  const loader: DefaultResourceLoader = new DefaultResourceLoader({
    cwd: config.cwd,
    agentDir: config.agentDir,
    settingsManager,
    systemPromptOverride: () => config.systemPrompt,
    appendSystemPromptOverride: (base) => (config.appendSystemPrompt ? [...base, config.appendSystemPrompt] : base),
    extensionFactories: [
      createHostExtension(config, () => skillReadRoots(loader.getSkills().skills)),
      ...(config.orchestrationTools.length && !config.planMode && !config.restricted
        ? [
            createArgosOrchestratorExtension({
              tools: config.orchestrationTools,
              call: async (toolCallId, toolName, input) =>
                await request<any>({ type: "mcpRequest", id: crypto.randomUUID(), toolCallId, toolName, input }),
            }),
          ]
        : []),
      ...(codemode ? [createCodemodeExtension({ mode: "on" })] : []),
    ],
  });
  await loader.reload({ resolveProjectTrust: async () => config.projectTrusted });

  const modelRuntime = await ModelRuntime.create({
    authPath: `${config.agentDir}/auth.json`,
    modelsPath: `${config.agentDir}/models.json`,
    allowModelNetwork: false,
  });
  // Overriding a provider replaces its built-in catalog; keep its decision and
  // image models so codemode scripts can still reach them.
  const nonChatModels = codemode
    ? modelRuntime.getAllModels(config.provider.id).filter((m: { type?: string }) => m.type && m.type !== "chat")
    : [];
  modelRuntime.registerProvider(config.provider.id, {
    name: config.provider.name,
    baseUrl: config.provider.baseUrl,
    api: apiFor(config.provider.api),
    headers: config.provider.headers,
    models: [
      {
        ...config.provider.model,
        api: apiFor(config.provider.api),
        cost: config.provider.model.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
      ...(nonChatModels as Array<any>),
    ],
  });
  await modelRuntime.setRuntimeApiKey(config.provider.id, config.provider.apiKey);
  for (const extra of codemode?.providers ?? []) {
    if (extra.id !== config.provider.id && extra.apiKey) {
      await modelRuntime.setRuntimeApiKey(extra.id, extra.apiKey);
    }
  }
  const model = modelRuntime.getModel(config.provider.id, config.provider.model.id);
  if (!model) {
    throw new Error(`Pi could not register model ${config.provider.id}/${config.provider.model.id}`);
  }

  const sessionManager = config.sessionFile
    ? SessionManager.open(config.sessionFile, config.sessionDir, config.cwd)
    : SessionManager.create(config.cwd, config.sessionDir);
  // The PowerShell tool is opt-in (Windows only): register it as an additional
  // SDK tool instead of narrowing pi's own tool selection
  // (docs/features/pi-0843-adoptions).
  // Plan mode keeps the shells; the tool_call hook lets only read-only commands run.
  const powershellTools =
    !config.restricted && config.enablePowershellTool && process.platform === "win32"
      ? [createPowerShellTool(config.cwd)]
      : [];
  const customTools = [...createMcpTools(config), ...powershellTools];
  // pi's `tools` allowlist filters custom tools too. The host already chose the
  // custom tools for this mode (submit_plan, manual_search, ...), so they must
  // be on the allowlist or plan mode loses submit_plan.
  const allowedTools = config.allowedTools
    ? [...new Set([...config.allowedTools, ...customTools.map((tool) => tool.name), ...(codemode ? ["codemode"] : [])])]
    : undefined;
  if (codemode && !allowedTools) {
    // `+name` adds to the default tools instead of replacing them.
    settingsManager.applyOverrides({ defaultTools: ["+codemode"] });
  }
  const created = await createAgentSession({
    cwd: config.cwd,
    agentDir: config.agentDir,
    modelRuntime,
    model,
    thinkingLevel: config.thinkingLevel as any,
    ...(allowedTools && { tools: allowedTools }),
    excludeTools: config.disabledTools,
    customTools,
    resourceLoader: loader,
    sessionManager,
    settingsManager,
  });
  session = created.session;
  usageBaseline = readSessionUsage(session);
  session.bindExtensions({ uiContext: createUiContext(), mode: "rpc" });
  session.subscribe(handleSessionEvent);

  const resources = [
    ...loader.getExtensions().errors.map((item: any) => ({
      severity: "error" as const,
      source: "extension",
      message: String(item.error ?? item),
    })),
    ...loader.getSkills().diagnostics.map((item: any) => ({
      severity: item.severity ?? "warning",
      source: "skill",
      message: item.message,
    })),
    ...loader.getPrompts().diagnostics.map((item: any) => ({
      severity: item.severity ?? "warning",
      source: "prompt",
      message: item.message,
    })),
  ];
  emit({ type: "ready", sessionFile: session.sessionFile, diagnostics: resources });
}

async function handle(command: PiWorkerCommand): Promise<void> {
  if (command.type === "init") {
    return initialize(command);
  }
  if (command.type === "permissionResponse" || command.type === "mcpResponse" || command.type === "uiResponse") {
    const waiter = pending.get(command.id);
    if (!waiter) {
      return;
    }
    pending.delete(command.id);
    if ("error" in command && command.error) {
      waiter.reject(new Error(command.error));
    } else if (command.type === "permissionResponse") {
      waiter.resolve(command.granted);
    } else if (command.type === "mcpResponse") {
      waiter.resolve(command.response);
    } else {
      waiter.resolve(command.value);
    }
    return;
  }
  if (!session || !init) {
    throw new Error("Pi worker has not been initialized.");
  }
  if (command.type === "dispose") {
    session.dispose();
    process.exit(0);
  }
  if (command.type === "abort") {
    await session.abort();
    return;
  }
  activeCommandId = command.id;
  lastAssistantTimestamp = undefined; // reset per command; only current command's message_end may set it
  lastAssistantError = undefined;
  emit({ type: "accepted", id: command.id, sessionFile: session.sessionFile });
  if (command.type === "steer" || command.type === "followUp") {
    // pi >= 1.5 runs input hooks before queueing. With session.steer()/followUp() a run that
    // settles during those hooks leaves the message queued on an idle agent, never processed.
    // prompt() re-checks isStreaming after the hooks: it queues while a run is active and
    // otherwise starts a new run with the message.
    await session.prompt(command.text, { streamingBehavior: command.type });
    return;
  }
  if (command.type === "compact") {
    await session.compact(command.instructions);
    emit({ type: "settled", id: command.id, sessionFile: session.sessionFile });
    lastAssistantTimestamp = undefined;
    activeCommandId = undefined;
    return;
  }
  await session.prompt(command.text);
}

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  let command: PiWorkerCommand;
  try {
    command = JSON.parse(line) as PiWorkerCommand;
  } catch (error) {
    diagnostic(error, "protocol");
    return;
  }
  void handle(command).catch((error) => {
    emit({
      type: "error",
      id: "id" in command ? command.id : undefined,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
  });
});

process.on("uncaughtException", (error) => {
  diagnostic(error, "uncaughtException");
  process.exit(1);
});
process.on("unhandledRejection", (error) => {
  diagnostic(error, "unhandledRejection");
  process.exit(1);
});
