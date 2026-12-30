import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import type { IEventPublisher, ProviderExecutionPort } from "@argos/backend-core";
import type {
  AssistantMessageBlock,
  MessageStartResult,
  SendMessageInput,
  ToolInteractionResponse,
  ToolInteractionResult,
} from "@argos/shared/types/agent-interface";
import type { MCPToolCall, MCPToolDefinition, MCPToolResponse } from "@argos/shared/types/core/mcp";
import { SessionBusyError } from "./sessionBusy";
import { deliveryMetadata } from "./deliveryTags";
import { TurnCoordinator } from "./turnCoordinator";
import type { TurnHandle } from "./turnCoordinator";
import type { LLM_PROVIDER, MODEL_META } from "@argos/shared/presenter";
import type { BunSessionRepository } from "./bun-session-repository";
import { usageDateKey } from "./bun-session-repository";
import type { DaemonConfigPresenter } from "./daemonConfigPresenter";
import { LlmUtilityExecution } from "./llmUtilityExecution";
import { PLAN_TOOL_DEFINITION } from "./planTool";
import { MANUAL_TOOL_DEFINITION } from "./manualTool";
import {
  FILE_TOOLS_GUIDANCE,
  PLAN_MODE_BUILTIN_TOOLS,
  PLAN_MODE_OVER_NOTE,
  PLAN_MODE_PROMPT,
  READ_ONLY_BUILTIN_TOOLS,
} from "./readOnlyCommand";
import type { TurnSnapshotService } from "./turnSnapshotService";
import { PI_WORKER_CAP, PI_WORKER_IDLE_MS, selectWorkersToEvict } from "./piWorkerPool";
import { resolveModelCost as sharedResolveModelCost } from "./modelCost";
import type { PiAgentProfileManager } from "./piAgentProfileManager";
import type { PiWorkerCommand, PiWorkerEvent, PiWorkerInit, PiWorkerProvider } from "./piWorkerProtocol";
import { describeErrorDetails, withErrorBlock } from "../diagnostics/errorDetails";
import {
  buildPermissionGateRequest,
  createOpenRouterDecisionsClient,
  isOpenRouterDecisionsBaseUrl,
  resolvePermissionAutoApproval,
} from "@argos/backend-core";

interface PendingInteraction {
  worker: ChildProcessWithoutNullStreams;
  workerRequestId: string;
  blockId: string;
  kind: "permission" | "ui";
}

interface ActiveTurn {
  handle: TurnHandle;
  commandId: string;
  requestId: string;
  messageId: string;
  userMessageId?: string;
  blocks: Array<AssistantMessageBlock>;
  resolve: () => void;
  reject: (error: Error) => void;
  /** Timestamp (ms) when thinking/reasoning started, if any. */
  thinkingStart?: number;
  /** Timestamp (ms) when the turn's prompt was dispatched (turn duration logging). */
  startedAt: number;
  /** The user request driving this turn — permission-gate context. */
  prompt: string;
}

/** How often idle Pi workers are checked for unloading. */
const PI_WORKER_SWEEP_MS = 60_000;

interface PiWorkerHandle {
  process: ChildProcessWithoutNullStreams;
  signature: string;
  ready: Promise<void>;
  turn?: ActiveTurn;
  sessionFile?: string;
  cwd: string;
  planMode: boolean;
  restricted: boolean;
  /** Resolved at build time; avoids a per-usage-event DB read. */
  modelId?: string;
  /** Last request or settle; idle workers are unloaded (piWorkerPool). */
  lastUsedAt: number;
  lastUsage?: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number; cost: number };
}

/**
 * Partial-snapshot persistence cadence: the final content is persisted by
 * finalizeAssistantMessage on settle, so mid-turn writes exist only for crash
 * recovery. Writing the full blocks array per delta/tool event is O(n²) over a
 * long turn and can wedge the daemon behind SQLite + JSON serialization
 * (docs/issues/stream-stall-recovery), so persist at most once per second.
 */
const SNAPSHOT_PERSIST_MIN_INTERVAL_MS = 1000;

/**
 * Permission auto-approval gate latency budget (docs/features/decision-models,
 * Phase 2). Waiting on the decision model is still far faster than a human
 * prompt, but it must not hang the worker's tool batch indefinitely.
 */
const PERMISSION_GATE_TIMEOUT_MS = 8000;

function resolveWorkerCommand(): { command: string; args: Array<string> } {
  const embeddedWorker = process.env.ARGOS_PI_WORKER_PATH;
  if (embeddedWorker) {
    return { command: embeddedWorker, args: [] };
  }
  // Set by the dev launcher (src/dev-bundle.ts) when the daemon runs from a bundle.
  const workerScript = process.env.ARGOS_PI_WORKER_SCRIPT;
  if (workerScript && fs.existsSync(workerScript)) {
    return { command: process.execPath, args: [workerScript] };
  }
  const sourceWorker = path.join(import.meta.dir, "piWorker.ts");
  if (fs.existsSync(sourceWorker) && !process.execPath.toLowerCase().includes("argos-daemon")) {
    return { command: process.execPath, args: [sourceWorker] };
  }
  const executable = process.platform === "win32" ? "argos-pi-worker.exe" : "argos-pi-worker";
  return { command: path.join(path.dirname(process.execPath), executable), args: [] };
}

function textFromInput(content: string | SendMessageInput): string {
  return typeof content === "string" ? content : content.text || "";
}

function modelFor(provider: LLM_PROVIDER, modelId: string): MODEL_META {
  const model = [...(provider.models ?? []), ...(provider.customModels ?? [])].find((item) => item.id === modelId);
  return model ?? { id: modelId, name: modelId, group: provider.name, providerId: provider.id };
}

function resolveModelCost(configPresenter: DaemonConfigPresenter, providerId: string, modelId: string) {
  return sharedResolveModelCost(configPresenter, providerId, modelId);
}

function workerProvider(
  configPresenter: DaemonConfigPresenter,
  provider: LLM_PROVIDER,
  modelId: string,
): PiWorkerProvider {
  const model = modelFor(provider, modelId);
  const cost = resolveModelCost(configPresenter, provider.id, modelId);
  const samplingParams = configPresenter.getModelConfig(modelId, provider.id).samplingParams ?? model.samplingParams;
  return {
    id: provider.id,
    name: provider.name,
    api: provider.apiType,
    apiKey: provider.apiKey || provider.oauthToken || "",
    baseUrl: provider.baseUrl || undefined,
    model: {
      id: model.id,
      name: model.name || model.id,
      reasoning: Boolean(model.reasoning),
      input: model.vision ? ["text", "image"] : ["text"],
      contextWindow: model.contextLength || 128_000,
      maxTokens: model.maxTokens || 8192,
      ...(samplingParams && { samplingParams }),
      ...(cost && { cost }),
    },
  };
}

/**
 * Argos providers whose ids match pi providers that serve decision or image
 * models with an API key alone (Cloudflare Workers AI also needs an account id).
 */
const CODEMODE_MODEL_PROVIDER_IDS = new Set([
  "openrouter",
  "openai",
  "vercel-ai-gateway",
  "github-copilot",
  "typesafe",
  "opencode",
]);

/** Codemode config when the user turned it on: enabled providers' keys for its `models` API. */
export function codemodeConfig(configPresenter: DaemonConfigPresenter): PiWorkerInit["codemode"] {
  if (configPresenter.getSetting<boolean>("pi_enable_codemode") !== true) {
    return undefined;
  }
  const providers = configPresenter
    .getProviders()
    .filter((provider) => provider.enable && CODEMODE_MODEL_PROVIDER_IDS.has(provider.id))
    .map((provider) => ({ id: provider.id, apiKey: provider.apiKey || provider.oauthToken || "" }))
    .filter((provider) => provider.apiKey);
  return { providers };
}

function stringifyResult(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (!value) {
    return "";
  }
  const record = value as { content?: unknown };
  if (Array.isArray(record.content)) {
    return record.content
      .map((item: any) => (item?.type === "text" ? item.text : (item?.text ?? JSON.stringify(item))))
      .join("\n");
  }
  return JSON.stringify(value);
}

export class PiProviderExecutionPort implements ProviderExecutionPort {
  private readonly workers = new Map<string, PiWorkerHandle>();
  private readonly interactions = new Map<string, PendingInteraction>();
  /** Whether each session's last prompt ran in plan mode (to say when it ends). */
  private readonly planModeTold = new Map<string, boolean>();
  /** In-flight MCP tool calls per session, aborted on STOP or worker exit. */
  private readonly inflightMcpCalls = new Map<string, Set<AbortController>>();
  /** Control requests (compaction) waiting on a worker; the worker counts as busy until they settle. */
  private readonly controlWaiters = new Map<
    string,
    { resolve: () => void; reject: (error: Error) => void; worker: PiWorkerHandle["process"] }
  >();
  private readonly utilityPort: LlmUtilityExecution;
  /** Turn lifecycle (busy reservation, status, drain), shared with the ACP port in the daemon. */
  private readonly turns: TurnCoordinator;
  /** Last partial-snapshot persist per session (see SNAPSHOT_PERSIST_MIN_INTERVAL_MS). */
  private readonly lastSnapshotPersistAt = new Map<string, number>();
  private readonly snapshotPersistTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Invoked after a turn completes successfully (used to drain pending inputs). */
  setTurnSettledHandler(handler: (sessionId: string) => void | Promise<void>): void {
    this.turns.setSettledHandler(handler);
  }

  constructor(
    private readonly configPresenter: DaemonConfigPresenter,
    private readonly sessionRepository: BunSessionRepository,
    private readonly profiles: PiAgentProfileManager,
    private readonly eventPublisher: IEventPublisher,
    private readonly mcp: {
      listTools(sessionId: string): Promise<Array<MCPToolDefinition>>;
      callTool(request: MCPToolCall, options?: { signal?: AbortSignal }): Promise<MCPToolResponse>;
    },
    /** Argos-owned scratch workspace used when a session has no project dir. */
    private readonly agentWorkspaceDir: string,
    private readonly turnSnapshots?: TurnSnapshotService,
    turnCoordinator?: TurnCoordinator,
  ) {
    this.utilityPort = new LlmUtilityExecution(configPresenter);
    this.turns = turnCoordinator ?? new TurnCoordinator({ sessionRepository, eventPublisher });
    this.evictionTimer = setInterval(() => this.evictIdleWorkers(), PI_WORKER_SWEEP_MS);
    this.evictionTimer.unref?.();
  }

  private readonly evictionTimer: ReturnType<typeof setInterval>;

  /** A turn, a prompt or an MCP call still needs this worker. */
  private workerBusy(sessionId: string, worker: PiWorkerHandle): boolean {
    if (worker.turn || this.turns.isBusy(sessionId) || (this.inflightMcpCalls.get(sessionId)?.size ?? 0) > 0) {
      return true;
    }
    for (const pending of this.interactions.values()) {
      if (pending.worker === worker.process) {
        return true;
      }
    }
    for (const waiter of this.controlWaiters.values()) {
      if (waiter.worker === worker.process) {
        return true;
      }
    }
    return false;
  }

  /**
   * Unloads idle workers past the idle limit, and the least recently used idle
   * ones while over the cap. `keep` is the worker just requested.
   */
  private evictIdleWorkers(keep?: string): void {
    const victims = selectWorkersToEvict(
      [...this.workers].map(([sessionId, worker]) => ({
        sessionId,
        busy: this.workerBusy(sessionId, worker),
        lastUsedAt: worker.lastUsedAt,
      })),
      { cap: PI_WORKER_CAP, idleMs: PI_WORKER_IDLE_MS, now: Date.now(), ...(keep && { keep }) },
    );
    for (const sessionId of victims) {
      const worker = this.workers.get(sessionId);
      if (!worker) {
        continue;
      }
      console.log(`[pi:${sessionId.slice(0, 8)}] unloading idle worker`);
      this.workers.delete(sessionId);
      this.send(worker.process, { type: "dispose" });
    }
  }

  async sendMessage(sessionId: string, content: string | SendMessageInput): Promise<MessageStartResult> {
    const session = await this.sessionRepository.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const text = textFromInput(content).trim();
    if (!text) {
      throw new Error("Message text is required.");
    }

    // Reject a busy session before writing any rows: otherwise the user and
    // assistant messages would be left behind as orphans. The coordinator's
    // reservation is synchronous, so it covers every await until the prompt
    // is sent.
    if (this.workers.get(sessionId)?.turn) {
      throw new SessionBusyError(sessionId);
    }
    const handle = this.turns.begin(sessionId);

    const requestId = randomUUID();
    let worker: PiWorkerHandle;
    let userMessageId: string;
    let messageId: string;
    let activeTurn!: ActiveTurn;
    let completed: Promise<void>;
    try {
      worker = await this.getWorker(sessionId);
      if (worker.turn) {
        throw new SessionBusyError(sessionId);
      }
      userMessageId = await this.sessionRepository.addMessage(
        sessionId,
        "user",
        JSON.stringify({ text, files: (typeof content === "string" ? undefined : content.files) ?? [] }),
        deliveryMetadata(content),
      );
      messageId = await this.sessionRepository.addMessage(sessionId, "assistant", JSON.stringify([]));

      completed = new Promise<void>((resolve, reject) => {
        activeTurn = {
          handle,
          commandId: requestId,
          requestId,
          messageId,
          userMessageId,
          blocks: [],
          resolve,
          reject,
          startedAt: Date.now(),
          prompt: text,
        };
        worker.turn = activeTurn;
      });
      if (this.turnSnapshots && userMessageId) {
        await this.turnSnapshots
          .beginTurn({ sessionId, userMessageId, workspace: worker.cwd, userText: text })
          .catch((error) => console.warn(`[undo:${sessionId.slice(0, 8)}] snapshot start failed`, error));
      }
      await this.turns.markRunning(handle);
    } catch (error) {
      // Failed before the prompt was sent: free the reservation and the worker.
      // `release`, not `abandon`: if `markRunning` moved the turn to running
      // before its status write failed, it must still be settled, or the
      // session would stay busy until a restart.
      await this.turns.release(handle);
      const stuck = this.workers.get(sessionId);
      if (stuck?.turn && stuck.turn === activeTurn) {
        stuck.turn = undefined;
      }
      throw error;
    }
    // The plan-mode note lives in the system prompt; once the user leaves plan
    // mode the model must also be told so, or it keeps planning (from Pine).
    const leftPlanMode = this.planModeTold.get(sessionId) === true && !worker.planMode;
    this.planModeTold.set(sessionId, worker.planMode);
    const promptText = leftPlanMode ? `${PLAN_MODE_OVER_NOTE}\n\n${text}` : text;
    this.send(worker.process, { type: "prompt", id: requestId, text: promptText });
    // Turn lifecycle logs make a silent/stuck turn distinguishable from a slow
    // one (docs/issues/stream-diagnostics-logging).
    console.log(`[pi:${sessionId.slice(0, 8)}] turn start request=${requestId.slice(0, 8)}`);

    // Mirror ACP: the route acks immediately; the turn runs in the worker and
    // streams via chat.stream.* events. Errors are published as chat.stream.failed.
    void (async () => {
      try {
        await completed;
        // Writes done/idle, then drains the pending-input lane (steer first,
        // then queue) unless STOP suppressed it for this turn.
        await this.turns.settle(handle, { ok: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const errorDetails = describeErrorDetails(error);
        console.error(`[pi] turn failed session=${sessionId}: ${errorDetails}`);
        try {
          await this.sessionRepository.setMessageError(
            messageId,
            withErrorBlock(activeTurn.blocks, message),
            JSON.stringify({
              runtime: "pi",
              error: { message, details: errorDetails, occurredAt: Date.now() },
            }),
          );
        } catch {
          // Best-effort; the failed event below is the source of truth for the UI.
        }
        if (this.turnSnapshots && activeTurn.userMessageId) {
          await this.turnSnapshots
            .endTurn({ sessionId, userMessageId: activeTurn.userMessageId })
            .catch((error: unknown) => console.error("[background]", error));
        }
        this.eventPublisher.publish("chat.stream.failed", {
          requestId,
          sessionId,
          messageId,
          failedAt: Date.now(),
          error: message,
        });
        await this.turns
          .settle(handle, { ok: false, reason: "generation-failed" })
          .catch((error: unknown) => console.error("[background]", error));
      } finally {
        // Backstop: never leave the session reserved if a path skipped settle.
        await this.turns.release(handle);
      }
    })();

    return { requestId, messageId, userMessageId };
  }

  /** A mid-turn failure that should show in the session state (the turn keeps running). */
  private async markError(sessionId: string): Promise<void> {
    await this.turns.reportStatus(sessionId, "error", "generation-failed");
  }

  getActiveGeneration(sessionId: string): { eventId: string; runId: string } | null {
    const turn = this.workers.get(sessionId)?.turn;
    return turn ? { eventId: turn.requestId, runId: turn.commandId } : null;
  }

  async steerActiveTurn(sessionId: string, content: string | SendMessageInput): Promise<void> {
    const worker = await this.getWorker(sessionId);
    const text = textFromInput(content).trim();
    if (!text) {
      return;
    }
    await this.sessionRepository.addMessage(
      sessionId,
      "user",
      JSON.stringify({ text, files: [] }),
      deliveryMetadata(content),
    );
    this.send(worker.process, { type: "steer", id: randomUUID(), text });
  }

  async followUp(sessionId: string, content: string | SendMessageInput): Promise<void> {
    const worker = await this.getWorker(sessionId);
    const text = textFromInput(content).trim();
    if (!text) {
      return;
    }
    this.send(worker.process, { type: "followUp", id: randomUUID(), text });
  }

  /** Abort every MCP tool call still running for a session. */
  private abortInflightMcpCalls(sessionId: string): void {
    const inflight = this.inflightMcpCalls.get(sessionId);
    if (!inflight) {
      return;
    }
    this.inflightMcpCalls.delete(sessionId);
    for (const controller of inflight) {
      controller.abort();
    }
  }

  async cancelGeneration(sessionId: string): Promise<void> {
    this.abortInflightMcpCalls(sessionId);
    const worker = this.workers.get(sessionId);
    if (!worker?.turn) {
      return;
    }
    // STOP must not auto-send queued work: suppress the pending-input drain
    // that this turn's settle would otherwise fire.
    this.turns.suppressDrain(sessionId);
    this.clearInteractionsForWorker(sessionId, worker, "Stopped before this request was answered.");
    this.send(worker.process, { type: "abort", id: worker.turn.commandId });
  }

  async compactSession(sessionId: string, instructions?: string): Promise<void> {
    const worker = await this.getWorker(sessionId);
    if (worker.turn) {
      throw new Error("Cannot compact while a Pi turn is active.");
    }
    const id = randomUUID();
    const completed = new Promise<void>((resolve, reject) =>
      this.controlWaiters.set(id, { resolve, reject, worker: worker.process }),
    );
    this.send(worker.process, { type: "compact", id, instructions });
    await completed;
  }

  async respondToolInteraction(
    sessionId: string,
    messageId: string,
    toolCallId: string,
    response: ToolInteractionResponse,
  ): Promise<ToolInteractionResult> {
    const pending = this.interactions.get(toolCallId);
    const worker = this.workers.get(sessionId);
    if (!pending || !worker?.turn || pending.worker !== worker.process) {
      if (pending) {
        this.interactions.delete(toolCallId);
      }
      await this.expireStaleInteraction(sessionId, messageId, toolCallId);
      return { handledInline: true };
    }
    this.interactions.delete(toolCallId);
    const turn = worker.turn;
    const block = findInteractionBlock(turn.blocks, pending.blockId);
    if (pending.kind === "permission") {
      const granted = response.kind === "permission" && response.granted;
      if (block) {
        block.status = granted ? "granted" : "denied";
      }
      this.send(pending.worker, { type: "permissionResponse", id: pending.workerRequestId, granted });
    } else {
      const value =
        response.kind === "question_option"
          ? response.optionLabel
          : response.kind === "question_custom"
            ? response.answerText
            : response.kind === "permission"
              ? response.granted
              : undefined;
      this.send(pending.worker, { type: "uiResponse", id: pending.workerRequestId, value });
      if (block) {
        block.status = value === undefined ? "denied" : "success";
      }
    }
    this.publishPromptChange(sessionId, turn);
    return { resumed: true, handledInline: true };
  }

  /**
   * A permission prompt can outlive its worker (restart, stop, timeout). The
   * renderer still shows it; answering it must clear the block instead of
   * silently doing nothing. Prefer the in-memory turn, else patch the persisted
   * assistant message and publish a non-settled snapshot for the UI.
   */
  private async expireStaleInteraction(sessionId: string, messageId: string, toolCallId: string): Promise<void> {
    const turn = this.workers.get(sessionId)?.turn;
    if (turn) {
      const block = turn.blocks.find(
        (item) => item.type === "action" && (item.id ?? item.tool_call?.id) === toolCallId && item.status === "pending",
      );
      if (block) {
        block.status = "denied";
        block.content = `${block.content ?? ""}\nThis request expired before it was answered.`.trim();
        this.publishPromptChange(sessionId, turn);
        return;
      }
    }

    let messages: Awaited<ReturnType<BunSessionRepository["listMessages"]>>;
    try {
      messages = await this.sessionRepository.listMessages(sessionId);
    } catch {
      return;
    }
    const message = messages.find((item) => item.id === messageId);
    if (!message) {
      return;
    }
    let blocks: Array<AssistantMessageBlock>;
    try {
      const parsed = JSON.parse(message.content) as Array<AssistantMessageBlock>;
      if (!Array.isArray(parsed)) {
        return;
      }
      blocks = parsed;
    } catch {
      return;
    }
    const block = blocks.find(
      (item) => item.type === "action" && (item.id ?? item.tool_call?.id) === toolCallId && item.status === "pending",
    );
    if (!block) {
      return;
    }
    block.status = "denied";
    block.content = `${block.content ?? ""}\nThis request expired before it was answered.`.trim();
    await this.sessionRepository.updateAssistantContent(messageId, blocks);
    this.eventPublisher.publish("chat.stream.updated", {
      kind: "snapshot",
      requestId: messageId,
      sessionId,
      messageId,
      updatedAt: Date.now(),
      blocks,
    });
  }

  testConnection(providerId: string, modelId?: string) {
    return this.utilityPort.testConnection(providerId, modelId);
  }

  generateCompletion(input: Parameters<LlmUtilityExecution["generateCompletion"]>[0]) {
    return this.utilityPort.generateCompletion(input);
  }

  transcribeAudio(providerId: string, modelId: string, audio: string, mimeType: string, filename?: string) {
    return this.utilityPort.transcribeAudio(providerId, modelId, audio, mimeType, filename);
  }

  async dispose(): Promise<void> {
    clearInterval(this.evictionTimer);
    for (const [sessionId, worker] of this.workers) {
      this.clearInteractionsForWorker(sessionId, worker, "Argos shut down before this request was answered.");
      this.send(worker.process, { type: "dispose" });
    }
    this.workers.clear();
  }

  /**
   * A pending permission/question belongs to one worker process. When that
   * process is replaced or stopped, answering it would write to a dead pipe and
   * leave the overlay stuck forever. Mark its blocks denied and publish a
   * snapshot so every client drops the stale prompt.
   */
  private clearInteractionsForWorker(sessionId: string, worker: PiWorkerHandle, reason: string): void {
    const turn = worker.turn;
    let changed = false;
    for (const [id, pending] of this.interactions) {
      if (pending.worker !== worker.process) {
        continue;
      }
      this.interactions.delete(id);
      const block = turn ? findInteractionBlock(turn.blocks, pending.blockId) : undefined;
      if (block) {
        block.status = "denied";
        block.content = `${block.content ?? ""}\n${reason}`.trim();
        changed = true;
      }
    }
    if (changed && turn) {
      this.publishSnapshot(sessionId, turn);
    }
  }

  private async getWorker(sessionId: string): Promise<PiWorkerHandle> {
    const config = await this.buildInit(sessionId);
    const signature = JSON.stringify({
      cwd: config.cwd,
      agentDir: config.agentDir,
      provider: config.provider,
      disabledTools: config.disabledTools,
      enablePowershellTool: config.enablePowershellTool === true,
      codemode: config.codemode ?? null,
      projectTrusted: config.projectTrusted,
      permissionMode: config.permissionMode,
      planMode: config.planMode === true,
      restricted: config.restricted === true,
      manualApproval: config.manualApproval === true,
      allowedTools: config.allowedTools,
      profileFingerprint: config.profileFingerprint,
      tools: config.tools.map((tool) => tool.function.name),
      orchestrationTools: config.orchestrationTools.map((tool) => tool.function.name),
    });
    const existing = this.workers.get(sessionId);
    if (existing && this.keepsWorker(existing, signature)) {
      existing.lastUsedAt = Date.now();
      await existing.ready;
      return existing;
    }
    if (existing) {
      this.abortInflightMcpCalls(sessionId);
      this.clearInteractionsForWorker(sessionId, existing, "The Pi worker restarted before this request was answered.");
      this.send(existing.process, { type: "dispose" });
      this.workers.delete(sessionId);
    }

    const executable = resolveWorkerCommand();
    const child = spawn(executable.command, executable.args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, PI_AGENT_DIR: config.agentDir },
    });
    let resolveReady!: () => void;
    let rejectReady!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    const handle: PiWorkerHandle = {
      process: child,
      signature,
      ready,
      modelId: config.provider.model.id,
      cwd: config.cwd,
      planMode: config.planMode === true,
      restricted: config.restricted === true,
      lastUsedAt: Date.now(),
    };
    this.workers.set(sessionId, handle);
    // A new process: make room under the cap by unloading idle ones.
    this.evictIdleWorkers(sessionId);
    readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => {
      try {
        void this.onEvent(sessionId, handle, JSON.parse(line) as PiWorkerEvent, resolveReady, rejectReady);
      } catch (error) {
        rejectReady(error instanceof Error ? error : new Error(String(error)));
      }
    });
    child.stderr.on("data", (chunk) => console.error(`[pi:${sessionId}] ${String(chunk).trimEnd()}`));
    // EPIPE when the worker dies mid-write must not become an uncaught exception.
    child.stdin.on("error", (error) => console.warn(`[pi:${sessionId}] worker stdin error:`, error.message));
    child.once("exit", (code, signal) => {
      const error = new Error(`Pi worker exited (${code ?? signal ?? "unknown"}).`);
      rejectReady(error);
      this.clearInteractionsForWorker(sessionId, handle, "The Pi worker exited before this request was answered.");
      handle.turn?.reject(error);
      // A compaction waiting on this worker would otherwise never finish.
      for (const [id, waiter] of this.controlWaiters) {
        if (waiter.worker === child) {
          this.controlWaiters.delete(id);
          waiter.reject(error);
        }
      }
      // Nothing is left to receive the results of this worker's MCP calls.
      if (this.workers.get(sessionId) === handle) {
        this.abortInflightMcpCalls(sessionId);
        this.workers.delete(sessionId);
      }
    });
    child.once("error", (error) => {
      rejectReady(error);
      this.clearInteractionsForWorker(sessionId, handle, "The Pi worker failed before this request was answered.");
      handle.turn?.reject(error);
    });
    this.send(child, config);
    await ready;
    return handle;
  }

  /**
   * Whether the worker already serving `sessionId` answers this request too.
   *
   * A turn running on it keeps the worker until the turn settles, whatever
   * changed in the config (model, tools, codemode, ...). A steer or follow-up
   * has to reach the turn that is running; and replacing the worker mid-turn
   * fails that turn, because the outgoing worker's exit rejects it, while the
   * request ends up with a worker that runs no turn. The new config applies to
   * the next request after the turn.
   */
  private keepsWorker(existing: PiWorkerHandle, signature: string): boolean {
    return Boolean(existing.turn) || existing.signature === signature;
  }

  private async buildInit(sessionId: string): Promise<PiWorkerInit> {
    const session = await this.sessionRepository.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const provider = (this.configPresenter.getProviders() as Array<LLM_PROVIDER>).find(
      (item) => item.id === session.providerId,
    );
    if (!provider) {
      throw new Error(`Provider not found: ${session.providerId}`);
    }
    const agent = await this.configPresenter.resolveArgosAgentConfig(session.agentId);
    const profileDir = this.profiles.ensureProfile(session.agentId);
    const settings = this.profiles.readSettings(session.agentId);
    const planMode = await this.sessionRepository.getPlanMode(sessionId);
    const restricted = await this.sessionRepository.getRestricted(sessionId);
    const fullProfile = !planMode && !restricted;
    const availableTools = fullProfile ? await this.mcp.listTools(sessionId) : [];
    const trustedProjects = Array.isArray(settings.trustedProjects) ? settings.trustedProjects : [];
    const projectDir = session.projectDir?.trim() || null;
    const defaultProjectPath = agent?.defaultProjectPath?.trim() || null;
    // No project attached: fall back to an Argos-owned scratch workspace
    // instead of the daemon's cwd, so the agent never litters arbitrary
    // directories (home, program files, the repo itself) with scripts.
    const usingScratchWorkspace = !projectDir && !defaultProjectPath;
    const cwd = projectDir || defaultProjectPath || this.agentWorkspaceDir;
    if (usingScratchWorkspace) {
      fs.mkdirSync(cwd, { recursive: true });
    }
    // The scratch workspace is created and owned by Argos, so it is trusted by
    // definition — the agent must not nag for trust confirmation in its own
    // private workspace.
    const projectTrusted = usingScratchWorkspace || trustedProjects.includes(path.resolve(cwd));
    const scratchGuidance = usingScratchWorkspace
      ? [
          `Workspace directory: ${cwd}`,
          "This directory is private to Argos and safe to write. When the task has no attached project, create one-off scripts, notes, and temp files here.",
          "Do not write files outside this directory unless the user explicitly provides an absolute path.",
        ].join("\n")
      : undefined;
    return {
      type: "init",
      sessionId,
      cwd,
      agentDir: profileDir,
      sessionDir: this.profiles.getSessionDir(session.agentId),
      sessionFile: this.sessionRepository.getPiSessionFile(sessionId),
      // Only the agent's own prompt replaces pi's base prompt (identity). Argos
      // guidance is appended, so pi's tool list and tool rules ("use edit for
      // targeted changes", "use write for new files") are kept.
      systemPrompt: agent?.systemPrompt?.trim() || undefined,
      appendSystemPrompt:
        [scratchGuidance, fullProfile ? FILE_TOOLS_GUIDANCE : undefined, planMode ? PLAN_MODE_PROMPT : undefined]
          .filter(Boolean)
          .join("\n\n") || undefined,
      provider: workerProvider(this.configPresenter, provider, session.modelId),
      thinkingLevel: (await this.sessionRepository.getGenerationSettings(sessionId))?.reasoningEffort,
      disabledTools: await this.sessionRepository.getDisabledAgentTools(sessionId),
      enablePowershellTool:
        process.platform === "win32" && this.configPresenter.getSetting<boolean>("pi_enable_powershell_tool") === true,
      codemode: codemodeConfig(this.configPresenter),
      tools: [
        ...availableTools.filter((tool) => tool.server.name !== "argos-orchestration"),
        ...(planMode ? [PLAN_TOOL_DEFINITION] : []),
        ...(restricted ? [] : [MANUAL_TOOL_DEFINITION]),
      ],
      orchestrationTools: fullProfile
        ? availableTools.filter((tool) => tool.server.name === "argos-orchestration")
        : [],
      projectTrusted,
      permissionMode: fullProfile ? await this.sessionRepository.getPermissionMode(sessionId) : "default",
      planMode,
      restricted,
      manualApproval: fullProfile ? await this.sessionRepository.getManualApproval(sessionId) : false,
      // Plan keeps bash (the worker lets only read-only commands run);
      // restricted runs get the read built-ins and never a shell.
      allowedTools: fullProfile
        ? undefined
        : planMode && !restricted
          ? [...PLAN_MODE_BUILTIN_TOOLS]
          : [...READ_ONLY_BUILTIN_TOOLS],
      profileFingerprint: JSON.stringify(settings),
    };
  }

  private async onEvent(
    sessionId: string,
    worker: PiWorkerHandle,
    event: PiWorkerEvent,
    resolveReady: () => void,
    rejectReady: (error: Error) => void,
  ): Promise<void> {
    if (event.type === "ready") {
      worker.sessionFile = event.sessionFile;
      if (event.sessionFile) {
        this.sessionRepository.setPiSessionFile(sessionId, event.sessionFile);
      }
      for (const item of event.diagnostics) {
        console[item.severity === "error" ? "error" : "warn"](`[pi:${item.source}] ${item.message}`);
      }
      resolveReady();
      return;
    }
    if (event.type === "error") {
      const error = new Error(event.message);
      if (!worker.sessionFile) {
        rejectReady(error);
      }
      if (event.id) {
        this.controlWaiters.get(event.id)?.reject(error);
        this.controlWaiters.delete(event.id);
      }
      worker.turn?.reject(error);
      worker.turn = undefined;
      return;
    }
    if (event.type === "diagnostic") {
      console[event.diagnostic.severity === "error" ? "error" : "warn"](
        `[pi:${event.diagnostic.source}] ${event.diagnostic.message}`,
      );
      return;
    }
    if (event.type === "notification") {
      console[event.level === "error" ? "error" : event.level === "warning" ? "warn" : "info"](
        `[pi:extension] ${event.message}`,
      );
      return;
    }
    if (event.type === "compaction") {
      if (event.phase === "failed") {
        const retryState = event.willRetry ? "will retry" : event.aborted ? "aborted" : "no retry";
        const detail = event.error ?? (event.aborted ? "aborted" : "unknown error");
        console.warn(`[pi:${sessionId}] compaction failed (reason=${event.reason}, ${retryState}): ${detail}`);
        if (!event.aborted && !event.willRetry) {
          // Terminal failure: annotate the active turn so the failure persists
          // in the message, and surface it in the session state
          // (docs/features/pi-0843-adoptions).
          const turn = worker.turn;
          if (turn) {
            turn.blocks.push({
              type: "content",
              content: `Context compaction failed (${event.reason}): ${detail}`,
              status: "error",
              timestamp: Date.now(),
            });
            this.publishSnapshot(sessionId, turn);
          }
          await this.markError(sessionId);
        }
      }
      return;
    }
    if (event.type === "mcpRequest") {
      // Track the in-flight call so STOP (cancelGeneration) can abort it:
      // task-augmented MCP calls then send tasks/cancel instead of running on.
      const controller = new AbortController();
      let inflight = this.inflightMcpCalls.get(sessionId);
      if (!inflight) {
        inflight = new Set();
        this.inflightMcpCalls.set(sessionId, inflight);
      }
      inflight.add(controller);
      try {
        const response = await this.mcp.callTool(
          {
            id: event.toolCallId,
            type: "function",
            function: { name: event.toolName, arguments: JSON.stringify(event.input) },
            conversationId: sessionId,
          },
          { signal: controller.signal },
        );
        this.send(worker.process, { type: "mcpResponse", id: event.id, response });
      } catch (error) {
        this.send(worker.process, {
          type: "mcpResponse",
          id: event.id,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        inflight.delete(controller);
        if (inflight.size === 0 && this.inflightMcpCalls.get(sessionId) === inflight) {
          this.inflightMcpCalls.delete(sessionId);
        }
      }
      return;
    }
    if (event.type === "permissionRequest" || event.type === "uiRequest") {
      if (event.type === "permissionRequest" && (worker.planMode || worker.restricted)) {
        this.send(worker.process, { type: "permissionResponse", id: event.id, granted: false });
        return;
      }
      if (event.type === "permissionRequest" && (await this.tryAutoApprovePermission(sessionId, worker, event))) {
        return;
      }
      this.addInteraction(sessionId, worker, event);
      return;
    }

    if (event.type === "usage") {
      worker.lastUsage = {
        input: event.usage.input,
        output: event.usage.output,
        cacheRead: event.usage.cacheRead,
        cacheWrite: event.usage.cacheWrite,
        total: event.usage.total,
        cost: event.usage.cost,
      };
      const turn = worker.turn;
      if (turn) {
        const usage = worker.lastUsage;
        this.sessionRepository.upsertUsageStat({
          messageId: turn.messageId,
          sessionId,
          // The Argos (Pi) agent is its own service in the usage view; the
          // underlying configured provider stays visible via the model id.
          providerId: "argos",
          modelId: worker.modelId || "argos",
          usageDate: usageDateKey(Date.now()),
          inputTokens: usage.input,
          cachedInputTokens: usage.cacheRead,
          cacheWriteInputTokens: usage.cacheWrite,
          outputTokens: usage.output,
          reasoningTokens: 0,
          totalTokens: usage.total,
          costUsd: usage.cost > 0 ? usage.cost : null,
          costSource: usage.cost > 0 ? "reported" : "none",
          createdAt: Date.now(),
        });
      }
      return;
    }

    if (event.type === "settled" && event.id && this.controlWaiters.has(event.id)) {
      this.controlWaiters.get(event.id)!.resolve();
      this.controlWaiters.delete(event.id);
      if (event.sessionFile) {
        this.sessionRepository.setPiSessionFile(sessionId, event.sessionFile);
      }
      return;
    }

    const turn = worker.turn;
    if (!turn) {
      return;
    }
    if (event.type === "delta") {
      const type = event.kind === "thinking" ? "reasoning_content" : "content";
      const previous = turn.blocks.at(-1);
      if (previous?.type === type && previous.status === "loading") {
        previous.content = `${previous.content ?? ""}${event.text}`;
      } else {
        turn.blocks.push({ type, content: event.text, status: "loading", timestamp: Date.now() });
      }
      this.publishSnapshot(sessionId, turn);
    } else if (event.type === "thinkingStart") {
      if (turn.thinkingStart === undefined) {
        turn.thinkingStart = Date.now();
      }
    } else if (event.type === "thinkingEnd") {
      const start = turn.thinkingStart ?? Date.now();
      const end = Date.now();
      turn.thinkingStart = undefined;
      const block = turn.blocks.at(-1);
      if (block?.type === "reasoning_content" && block.status === "loading") {
        block.reasoning_time = { start, end };
      }
      this.publishSnapshot(sessionId, turn);
    } else if (event.type === "toolStart") {
      turn.blocks.push({
        id: event.toolCallId,
        type: "tool_call",
        status: "loading",
        timestamp: Date.now(),
        tool_call: { id: event.toolCallId, name: event.toolName, params: JSON.stringify(event.input) },
      });
      this.publishSnapshot(sessionId, turn);
    } else if (event.type === "toolEnd") {
      const block = turn.blocks.find((item) => item.id === event.toolCallId);
      if (block) {
        block.status = event.isError ? "error" : "success";
        block.tool_call = { ...block.tool_call!, response: stringifyResult(event.result) };
        // Surface long-running tools: silence during a slow tool otherwise looks
        // identical to a wedged turn in the UI.
        const toolMs = Date.now() - (block.timestamp ?? turn.startedAt);
        if (toolMs > 5000) {
          console.log(
            `[pi:${sessionId.slice(0, 8)}] tool ${event.toolName ?? "?"} took ${(toolMs / 1000).toFixed(1)}s ` +
              `request=${turn.requestId.slice(0, 8)}`,
          );
        }
      }
      this.publishSnapshot(sessionId, turn);
    } else if (event.type === "bashUpdate") {
      const target =
        (event.toolCallId ? turn.blocks.find((item) => item.id === event.toolCallId) : undefined) ??
        [...turn.blocks].reverse().find((item) => item.type === "tool_call" && item.status === "loading");
      if (target && target.status === "loading") {
        target.tool_call = {
          ...target.tool_call!,
          response: `${target.tool_call?.response ?? ""}${event.delta}`,
        };
        this.publishSnapshot(sessionId, turn);
      }
    } else if (event.type === "settled") {
      for (const block of turn.blocks) {
        if (block.status === "loading") {
          block.status = "success";
        }
      }
      // A prompt still pending when the turn ends can never be answered; never
      // persist it as pending or the overlay (and composer) stays locked.
      for (const block of turn.blocks) {
        if (block.type === "action" && block.status === "pending") {
          block.status = "denied";
          block.content = `${block.content ?? ""}\nThe turn ended before this request was answered.`.trim();
        }
      }
      for (const [id, pending] of this.interactions) {
        if (pending.worker === worker.process) {
          this.interactions.delete(id);
        }
      }
      // If thinking never emitted thinkingEnd (e.g. the run ended mid-thought),
      // close the window with the assistant message timestamp from the worker.
      if (turn.thinkingStart !== undefined) {
        const block = turn.blocks.find((item) => item.type === "reasoning_content" && item.status === "success");
        if (block) {
          block.reasoning_time = {
            start: turn.thinkingStart,
            end: event.messageTimestamp ?? Date.now(),
          };
        }
        turn.thinkingStart = undefined;
      }
      worker.turn = undefined;
      worker.lastUsedAt = Date.now();
      if (event.error) {
        if (event.sessionFile) {
          this.sessionRepository.setPiSessionFile(sessionId, event.sessionFile);
        }
        // The rejected turn keeps its partial reply, shows the error, and ends as failed.
        turn.reject(new Error(event.error));
        return;
      }
      if (this.turnSnapshots && turn.userMessageId) {
        await this.turnSnapshots
          .endTurn({ sessionId, userMessageId: turn.userMessageId })
          .catch((error) => console.warn(`[undo:${sessionId.slice(0, 8)}] snapshot end failed`, error));
      }
      try {
        await this.sessionRepository.finalizeAssistantMessage(
          turn.messageId,
          turn.blocks,
          JSON.stringify({ runtime: "pi" }),
        );
        this.eventPublisher.publish("chat.stream.completed", {
          requestId: turn.requestId,
          sessionId,
          messageId: turn.messageId,
          completedAt: Date.now(),
        });
        console.log(
          `[pi:${sessionId.slice(0, 8)}] turn settled request=${turn.requestId.slice(0, 8)} ` +
            `blocks=${turn.blocks.length} duration=${((Date.now() - turn.startedAt) / 1000).toFixed(1)}s`,
        );
        turn.resolve();
        if (event.sessionFile) {
          this.sessionRepository.setPiSessionFile(sessionId, event.sessionFile);
        }
      } catch (error) {
        turn.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  /**
   * Permission auto-approval gate (docs/features/decision-models, Phase 2).
   * Returns true when the call was granted without the user: the worker
   * received `permissionResponse { granted: true }` and a persisted audit
   * block replaced the human prompt. Every other outcome — toggle off, no
   * decision model, gate error, inconclusive or below-threshold answer —
   * returns false so the normal human prompt shows. Never auto-denies.
   */
  private async tryAutoApprovePermission(
    sessionId: string,
    worker: PiWorkerHandle,
    event: Extract<PiWorkerEvent, { type: "permissionRequest" }>,
  ): Promise<boolean> {
    const turn = worker.turn;
    if (!turn) {
      return false;
    }
    const gate = await this.resolvePermissionGateConfig(sessionId);
    if (!gate) {
      return false;
    }

    try {
      const client = createOpenRouterDecisionsClient({
        apiKey: gate.apiKey,
        timeoutMs: PERMISSION_GATE_TIMEOUT_MS,
        sessionId: gate.agentId,
      });
      const response = await client.ask({
        model: gate.modelId,
        ...buildPermissionGateRequest({
          toolName: event.toolName,
          input: event.input,
          workspace: gate.workspace,
          task: turn.prompt || undefined,
        }),
        providerPreferences: { dataCollection: "deny" },
      });

      // The turn may have settled or been cancelled while the gate ran.
      // Unblock the worker's pending hook (a deny is moot on a dead turn but
      // must never attach an audit block to a different turn) without
      // surfacing a stale human prompt.
      if (worker.turn !== turn) {
        this.send(worker.process, { type: "permissionResponse", id: event.id, granted: false });
        console.log(`[pi:${sessionId.slice(0, 8)}] permission gate for ${event.toolName} discarded (turn changed)`);
        return true;
      }

      const decision = resolvePermissionAutoApproval(response.answers);
      if (decision.outcome !== "approve") {
        console.log(
          `[pi:${sessionId.slice(0, 8)}] permission gate: ${event.toolName} ` +
            `${decision.outcome === "ask" ? "not safe enough" : "inconclusive"}; asking user`,
        );
        return false;
      }

      // Grant + audit: a persisted granted block replaces the human prompt.
      this.send(worker.process, { type: "permissionResponse", id: event.id, granted: true });
      turn.blocks.push({
        id: event.toolCallId,
        type: "action",
        action_type: "tool_call_permission",
        content: `Auto-approved ${event.toolName} (decision model, p=${decision.probability.toFixed(2)}).`,
        status: "granted",
        timestamp: Date.now(),
        tool_call: { id: event.toolCallId, name: event.toolName, params: JSON.stringify(event.input ?? {}) },
        extra: {
          needsUserAction: false,
          autoApproved: true,
          autoApproveProbability: decision.probability,
          decisionModel: gate.modelId,
          providerId: "pi",
        } as any,
      });
      this.publishSnapshot(sessionId, turn);
      console.log(
        `[pi:${sessionId.slice(0, 8)}] auto-approved ${event.toolName} ` +
          `(decision model p=${decision.probability.toFixed(2)}) request=${turn.requestId.slice(0, 8)}`,
      );
      return true;
    } catch (error) {
      console.warn(
        `[pi:${sessionId.slice(0, 8)}] permission gate unavailable (${event.toolName}); asking user:`,
        error instanceof Error ? error.message : error,
      );
      return false;
    }
  }

  private async resolvePermissionGateConfig(
    sessionId: string,
  ): Promise<{ apiKey: string; modelId: string; agentId: string; workspace?: string } | null> {
    try {
      const session = await this.sessionRepository.get(sessionId);
      if (!session) {
        return null;
      }
      const agent = await this.configPresenter.resolveArgosAgentConfig(session.agentId);
      if (agent?.permissionAutoApproval !== true) {
        return null;
      }
      const providerId = agent?.decisionModel?.providerId?.trim();
      const modelId = agent?.decisionModel?.modelId?.trim();
      if (!providerId || !modelId) {
        return null;
      }
      const provider = (this.configPresenter.getProviders() as Array<LLM_PROVIDER>).find(
        (item) => item.id === providerId,
      );
      if (!provider?.apiKey || provider.enable === false || !isOpenRouterDecisionsBaseUrl(provider.baseUrl)) {
        return null;
      }
      return {
        apiKey: provider.apiKey,
        modelId,
        agentId: session.agentId,
        workspace: session.projectDir?.trim() || undefined,
      };
    } catch {
      return null;
    }
  }

  private addInteraction(
    sessionId: string,
    worker: PiWorkerHandle,
    event: Extract<PiWorkerEvent, { type: "permissionRequest" | "uiRequest" }>,
  ): void {
    const turn = worker.turn;
    if (!turn) {
      return;
    }
    const blockId = event.type === "permissionRequest" ? event.toolCallId : event.id;
    const toolName = event.type === "permissionRequest" ? event.toolName : event.method;
    const params = event.type === "permissionRequest" ? event.input : event.message;
    const extra: Record<string, unknown> = { needsUserAction: true, permissionRequestId: blockId, providerId: "pi" };
    if (event.type === "uiRequest") {
      extra.questionText = event.title;
      extra.questionOptions = event.options;
      extra.questionCustom = event.method === "input" || event.method === "editor";
    }
    turn.blocks.push({
      id: blockId,
      type: "action",
      action_type: event.type === "permissionRequest" ? "tool_call_permission" : "question_request",
      content:
        event.type === "permissionRequest"
          ? event.reason
            ? `Pi requests permission to run ${toolName}: it ${event.reason}.`
            : `Pi requests permission to run ${toolName}.`
          : event.title,
      status: "pending",
      timestamp: Date.now(),
      tool_call: { id: blockId, name: toolName, params: JSON.stringify(params ?? {}) },
      extra: extra as any,
    });
    this.interactions.set(blockId, {
      worker: worker.process,
      workerRequestId: event.id,
      blockId,
      kind: event.type === "permissionRequest" ? "permission" : "ui",
    });
    this.publishPromptChange(sessionId, turn);
  }

  /**
   * A prompt appearing or being answered: save it now instead of on the 1s
   * throttle, so a reload, a second client or argos_session_wait sees the
   * prompt's real state right away.
   */
  private publishPromptChange(sessionId: string, turn: ActiveTurn): void {
    this.lastSnapshotPersistAt.set(sessionId, Date.now());
    this.persistSnapshotBlocks(turn);
    this.publishSnapshot(sessionId, turn);
    // The session reads `blocked` while any prompt of the turn is unanswered.
    const waiting = turn.blocks.some((block) => block.type === "action" && block.status === "pending");
    this.turns
      .setWaitingForUser(turn.handle, waiting)
      .catch((error: unknown) => console.warn(`[pi:${sessionId.slice(0, 8)}] status write failed`, error));
  }

  private publishSnapshot(sessionId: string, turn: ActiveTurn): void {
    this.persistSnapshotBlocksThrottled(sessionId, turn);
    this.eventPublisher.publish("chat.stream.updated", {
      kind: "snapshot",
      requestId: turn.requestId,
      sessionId,
      messageId: turn.messageId,
      updatedAt: Date.now(),
      blocks: turn.blocks,
    });
  }

  /**
   * Persistence is not on the streaming hot path: the final content is persisted
   * by finalizeAssistantMessage on settled, and a failed write here must not
   * stall or drop the live stream. Partial snapshots are written at most once
   * per second per session (leading edge + one guarded trailing flush).
   */
  private persistSnapshotBlocksThrottled(sessionId: string, turn: ActiveTurn): void {
    const now = Date.now();
    const last = this.lastSnapshotPersistAt.get(sessionId) ?? 0;
    if (now - last >= SNAPSHOT_PERSIST_MIN_INTERVAL_MS) {
      this.lastSnapshotPersistAt.set(sessionId, now);
      this.persistSnapshotBlocks(turn);
      return;
    }
    if (this.snapshotPersistTimers.has(sessionId)) {
      return;
    }
    const timer = setTimeout(
      () => {
        this.snapshotPersistTimers.delete(sessionId);
        // Skip when the turn settled meanwhile — finalizeAssistantMessage already
        // persisted the final content; a trailing write must never overwrite it.
        const currentTurn = this.workers.get(sessionId)?.turn;
        if (currentTurn && currentTurn.messageId === turn.messageId) {
          this.lastSnapshotPersistAt.set(sessionId, Date.now());
          this.persistSnapshotBlocks(currentTurn);
        }
      },
      SNAPSHOT_PERSIST_MIN_INTERVAL_MS - (now - last),
    );
    this.snapshotPersistTimers.set(sessionId, timer);
  }

  private persistSnapshotBlocks(turn: ActiveTurn): void {
    void this.sessionRepository
      .updateAssistantContent(turn.messageId, turn.blocks)
      .catch((error: unknown) => console.error("[background]", error));
  }

  private send(worker: ChildProcessWithoutNullStreams, command: PiWorkerCommand): void {
    // A crashed/exited worker has a destroyed stdin; writing would emit EPIPE.
    if (worker.stdin.destroyed || worker.stdin.writableEnded) {
      return;
    }
    worker.stdin.write(`${JSON.stringify(command)}\n`);
  }
}

/**
 * Pi emits tool_execution_start before the permission hook, so the tool_call
 * block and its permission/question action share one toolCallId. Interaction
 * lookups must target the action block, not the tool_call sibling.
 */
function findInteractionBlock(
  blocks: Array<AssistantMessageBlock>,
  blockId: string,
): AssistantMessageBlock | undefined {
  return blocks.find((item) => item.type === "action" && item.id === blockId);
}
