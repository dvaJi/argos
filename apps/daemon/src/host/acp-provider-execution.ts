import { unsafeCoerce } from "@argos/shared/lib/coerce";
import type { ProviderExecutionPort, IEventPublisher } from "@argos/backend-core";
import type {
  SendMessageInput,
  MessageStartResult,
  ToolInteractionResponse,
  ToolInteractionResult,
} from "@argos/shared/types/agent-interface";
import type * as schema from "@agentclientprotocol/sdk/unstable";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  getAcpConfigOption,
  getLegacyModeState,
  hasAcpConfigStateData,
  AcpContentMapper,
  normalizeAcpConfigState,
  updateAcpConfigStateValue,
} from "@argos/acp-runtime";
import { createAcpRuntime } from "@argos/acp-runtime";
import type { AcpRuntime, AcpCursorEntry, InMemoryMcpServerFactory } from "@argos/acp-runtime";
import { runAcpDebugAction, computeAcpDiagnostics } from "@argos/acp-runtime";
import { AcpSessionPersistence } from "@argos/acp-runtime/session/acpSessionPersistence";
import type { AcpSessionRecord } from "@argos/acp-runtime/session/acpSessionManager";
import type { AcpProcessHandle } from "@argos/acp-runtime/process/acpProcessManager";
import type { DaemonConfigPresenter } from "./daemonConfigPresenter";
import type { BunSessionRepository } from "./bun-session-repository";
import type { SessionWithState } from "@argos/shared/types/agent-interface";
import { usageDateKey } from "./bun-session-repository";
import { createDaemonAcpPorts } from "./acpPorts";
import { createDaemonAcpSqlitePresenter } from "./daemonAcpSqlite";
import type { ToolchainService } from "./toolchains/service";
import { DaemonAcpAuthRuntime } from "./acpAuthRuntime";
import { RESTRICTED_ACP_ERROR } from "./agentModel";
import { resolvePtyTerminalCtor } from "../terminal/daemonTerminalRuntime";
import { isAuthRequiredError } from "@argos/acp-runtime/protocol/acpCapabilities";
import { methods as acpMethods, PROTOCOL_VERSION } from "@agentclientprotocol/sdk/unstable";
import type { AcpConfigState, AcpAgentDiagnostics, AcpDebugRequest, AcpDebugRunResult } from "@argos/shared/presenter";
import { summarizeFileChangesFromBlocks } from "./acpFileChanges";
import { describeErrorDetails, withErrorBlock } from "../diagnostics/errorDetails";
import type { TurnSnapshotService } from "./turnSnapshotService";
import { SessionBusyError } from "./sessionBusy";
import { provisionalTitle } from "./sessionTitle";
import { TurnCoordinator } from "./turnCoordinator";
import { deliveryMetadata } from "./deliveryTags";
import type { TurnHandle } from "./turnCoordinator";

const ACP_PROVIDER_ID = "acp";

const normalizePlanStatus = (status: unknown): "pending" | "in_progress" | "completed" => {
  if (status === "completed" || status === "done") {
    return "completed";
  }
  if (status === "in_progress") {
    return "in_progress";
  }
  return "pending";
};

type PendingAcpPermission = {
  sessionId: string;
  toolCallId: string;
  options: Array<schema.PermissionOption>;
  resolve: (response: schema.RequestPermissionResponse) => void;
};

type PendingAcpElicitation = {
  sessionId: string;
  /** The agent-provided elicitation id (URL mode), for `elicitation/complete` correlation. */
  agentElicitationId?: string | null;
  resolve: (response: schema.CreateElicitationResponse) => void;
};

/**
 * Daemon ACP execution adapter. Spawns and drives ACP agents via the shared
 * `createAcpRuntime`, streaming `session/update` notifications to attached
 * clients through the daemon `BunEventPublisher`.
 *
 * Sessions persist to the daemon's SQLite `acp_sessions` table (resume across
 * daemon restarts). Agent runtimes (`npx`/`uvx`/`node`) resolve through the
 * managed toolchain service, falling through to `$PATH` when unconfigured.
 */
/** Partial-output persistence cadence while a turn streams (matches the Pi port). */
const SNAPSHOT_PERSIST_MIN_INTERVAL_MS = 1000;

interface AcpTurnState {
  handle: TurnHandle;
  sessionId: string;
  requestId: string;
  messageId: string;
  /** The turn's user message, for closing its undo snapshot. */
  userMessageId: string | null;
  /** Display name used in user-facing prompts ("Claude Code requests permission…"). */
  agentName: string;
  blocks: Array<Record<string, unknown>>;
  lastPersistAt: number;
  persistTimer: ReturnType<typeof setTimeout> | null;
}

export class AcpProviderExecutionPort implements ProviderExecutionPort {
  private runtimePromise: Promise<AcpRuntime> | null = null;
  private authRuntimePromise: Promise<DaemonAcpAuthRuntime> | null = null;
  /** Streaming state of each running turn, keyed by assistant message id. */
  private readonly turnStates = new Map<string, AcpTurnState>();
  private activeTurns = new Map<
    string,
    {
      controller: AbortController;
      eventId: string;
      runId: string;
      donePromise: Promise<void>;
      doneResolve: () => void;
    }
  >();
  private pendingPermissions = new Map<string, PendingAcpPermission>();
  private pendingElicitations = new Map<string, PendingAcpElicitation>();
  private sessionCursors = new Map<string, Array<AcpCursorEntry>>();
  /**
   * Last agent-side anchor for each turn, keyed by conversation and assistant message.
   * Lets a per-message fork resolve the cursor at the end of that turn. In
   * memory only, like `sessionCursors`: both vanish on restart together.
   */
  private readonly turnAnchors = new Map<string, Map<string, string>>();
  private readonly contentMapper = new AcpContentMapper();
  /** Turn lifecycle (busy reservation, status, drain), shared with the Pi port in the daemon. */
  private readonly turns: TurnCoordinator;

  /** Invoked after a turn completes successfully (used to drain pending inputs). */
  setTurnSettledHandler(handler: (sessionId: string) => void | Promise<void>): void {
    this.turns.setSettledHandler(handler);
  }

  constructor(
    private readonly configPresenter: DaemonConfigPresenter,
    private readonly sessionRepository: BunSessionRepository,
    private readonly eventPublisher: IEventPublisher,
    private readonly deps: {
      dataDir: string;
      appVersion: string;
      toolchains: ToolchainService;
      /**
       * Late-bound in-memory MCP server lookup (the daemon MCP ports are built
       * after this port). Served to ACP agents over MCP-over-ACP.
       */
      getInMemoryServer?: InMemoryMcpServerFactory;
      /** The agent named its own session (`session_info_update`). */
      onAgentTitle?: (sessionId: string, title: string) => void;
      db: {
        prepare(sql: string): {
          get(...p: Array<unknown>): unknown;
          all(...p: Array<unknown>): Array<unknown>;
          run(...p: Array<unknown>): { changes: number };
        };
      };
    },
    private readonly turnSnapshots?: TurnSnapshotService,
    turnCoordinator?: TurnCoordinator,
  ) {
    this.turns = turnCoordinator ?? new TurnCoordinator({ sessionRepository, eventPublisher });
  }

  private async getRuntime(): Promise<AcpRuntime> {
    if (!this.runtimePromise) {
      this.runtimePromise = (async () => {
        const ports = createDaemonAcpPorts({
          dataDir: this.deps.dataDir,
          appVersion: this.deps.appVersion,
          eventPublisher: this.eventPublisher,
          toolchains: this.deps.toolchains,
          // The whole handle goes to the bridge: it serves `server` per request
          // and needs `destroy` to release each build (timers).
          createInMemoryServer: this.deps.getInMemoryServer,
        });
        const sessionPersistence = new AcpSessionPersistence(createDaemonAcpSqlitePresenter(this.deps.db), () =>
          ports.paths.homeDir(),
        );
        const acpProvider = unsafeCoerce<{ getProviderById(id: string): unknown }>(
          this.configPresenter,
        ).getProviderById(ACP_PROVIDER_ID) as { id: string; name: string } | undefined;
        return createAcpRuntime({
          provider: (acpProvider ?? { id: ACP_PROVIDER_ID, name: "ACP" }) as never,
          configPresenter: this.configPresenter as never,
          sessionPersistence,
          ports,
        });
      })();
    }
    return this.runtimePromise;
  }

  /** Auth flows (agent-method authenticate + terminal login TUI). */
  private async getAuthRuntime(): Promise<DaemonAcpAuthRuntime> {
    if (!this.authRuntimePromise) {
      this.authRuntimePromise = (async () => {
        const runtime = await this.getRuntime();
        return new DaemonAcpAuthRuntime({
          eventPublisher: this.eventPublisher,
          getProcessManager: async () => runtime.processManager,
          resolveLaunchSpec: async (agentId, workdir) => {
            const spec = await this.configPresenter.resolveAcpLaunchSpec(agentId, workdir);
            // Route the launch command through the managed toolchains
            // (npx -> node npx-cli.js etc.) and prepend resolved bin dirs —
            // mirroring the process manager's launch pipeline for normal
            // sessions, so terminal auth works for managed runtimes too.
            const rewritten = await this.deps.toolchains.resolveCommand(spec.command, spec.args ?? []);
            const binDirs = this.deps.toolchains.binDirsSync();
            const env: Record<string, string> = { ...spec.env };
            if (binDirs.length > 0) {
              const existingKey = Object.keys(env).find((key) => key.toLowerCase() === "path");
              const key = existingKey ?? (process.platform === "win32" ? "Path" : "PATH");
              env[key] = [...binDirs, env[key] ?? ""].filter(Boolean).join(path.delimiter);
            }
            return { command: rewritten.command, args: rewritten.args, env };
          },
          ptyFactory: (options) => {
            const ctor = resolvePtyTerminalCtor();
            return unsafeCoerce<{ write: (data: string | Uint8Array) => void; kill: (signal?: string) => void }>(
              new ctor({
                cols: options.cols,
                rows: options.rows,
                data: (_terminal, data) =>
                  options.onData(typeof data === "string" ? new TextEncoder().encode(data) : data),
              }),
            );
          },
          spawnPty: (argv, options) =>
            unsafeCoerce<{
              write: (data: string | Uint8Array) => void;
              kill: (signal?: string) => void;
              exited: Promise<number>;
            }>(
              Bun.spawn(
                argv,
                unsafeCoerce<Parameters<typeof Bun.spawn>[1]>({
                  cwd: options.cwd,
                  env: options.env,
                  terminal: options.terminal,
                }),
              ),
            ),
        });
      })();
    }
    return this.authRuntimePromise;
  }

  /** Entry point for the ACP auth dialog (agent + terminal methods). */
  async startAcpAuth(input: { agentId: string; workdir?: string; methodId: string }): Promise<{
    mode: "agent" | "terminal";
    runId: string | null;
  }> {
    const auth = await this.getAuthRuntime();
    return await auth.start(input);
  }

  async writeAcpAuthInput(agentId: string, runId: string, data: string): Promise<void> {
    const auth = await this.getAuthRuntime();
    auth.write(agentId, runId, data);
  }

  async cancelAcpAuth(agentId: string): Promise<void> {
    const auth = await this.getAuthRuntime();
    auth.cancel({ agentId });
  }

  /** Resolve a pending auth-phase ACP elicitation with the renderer's decision. */
  async respondAcpAuthElicitation(
    requestId: string,
    action: "accept" | "decline" | "cancel",
    content?: Record<string, string | number | boolean | Array<string>>,
  ): Promise<boolean> {
    const auth = await this.getAuthRuntime();
    return auth.respondAcpAuthElicitation(requestId, action, content);
  }

  private async getSessionRecord(conversationId: string): Promise<AcpSessionRecord | null> {
    const runtime = await this.getRuntime();
    return runtime.sessionManager.getSession(conversationId);
  }

  /**
   * Workdir for a turn: the live ACP session record wins, then the folder the
   * conversation was created in. Without the `projectDir` fallback a session
   * started through `sessions.create` (the mobile app) had no in-memory record
   * yet, so the first turn ran in the daemon's home directory instead of the
   * project.
   */
  private resolveTurnWorkdir(
    record: AcpSessionRecord | null,
    session: { projectDir?: string | null },
  ): string | undefined {
    const recordWorkdir = record?.workdir?.trim();
    if (recordWorkdir) {
      return recordWorkdir;
    }
    const projectDir = session.projectDir?.trim();
    return projectDir || undefined;
  }

  async sendMessage(sessionId: string, content: string | SendMessageInput): Promise<MessageStartResult> {
    const session = await this.sessionRepository.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    // An ACP agent runs its own tools; permission requests are up to the agent,
    // so Argos cannot hold it to read-only. Refuse instead of running unrestricted.
    if (await this.sessionRepository.getRestricted(sessionId)) {
      throw new Error(RESTRICTED_ACP_ERROR);
    }
    // Single-flight: reject before writing any rows. The coordinator's
    // reservation is synchronous, so it also covers the awaits in startTurn.
    if (this.activeTurns.has(sessionId)) {
      throw new SessionBusyError(sessionId);
    }
    const handle = this.turns.begin(sessionId);
    try {
      return await this.startTurn(sessionId, session, content, handle);
    } catch (error) {
      // Failed before the turn ran: free the reservation. `release` also settles
      // a turn that `markRunning` moved to running before its status write failed.
      await this.turns.release(handle);
      throw error;
    }
  }

  private async startTurn(
    sessionId: string,
    session: NonNullable<Awaited<ReturnType<BunSessionRepository["get"]>>>,
    content: string | SendMessageInput,
    handle: TurnHandle,
  ): Promise<MessageStartResult> {
    const agentId = session.modelId || "";
    const agents = (await this.configPresenter.getAcpAgents()) as Array<{ id: string; name: string }>;
    const agent = agents.find((entry) => entry.id === agentId);
    if (!agent) {
      throw new Error(`ACP agent not found for model ${agentId}`);
    }

    const text = typeof content === "string" ? content : content.text || "";
    const files = typeof content === "string" ? [] : (content.files ?? []);
    const prompt: SendMessageInput = { text, files };

    const requestId = randomUUID();

    const userMessageId = await this.sessionRepository.addMessage(
      sessionId,
      "user",
      JSON.stringify({
        text,
        files: files.map((file) => ({
          name: file.name,
          path: file.path,
          type: file.type,
          mimeType: file.mimeType,
          size: file.size,
        })),
      }),
      deliveryMetadata(content),
    );

    const assistantMessageId = await this.sessionRepository.addMessage(sessionId, "assistant", JSON.stringify([]));

    if (session.isDraft) {
      await this.sessionRepository.activateDraftSession(sessionId, provisionalTitle(text));
    }

    const runtime = await this.getRuntime();
    const record = await this.getSessionRecord(sessionId);
    const workdir = this.resolveTurnWorkdir(record, session);
    const controller = new AbortController();
    let doneResolve!: () => void;
    const donePromise = new Promise<void>((resolve) => {
      doneResolve = resolve;
    });
    this.activeTurns.set(sessionId, {
      controller,
      eventId: assistantMessageId,
      runId: requestId,
      donePromise,
      doneResolve,
    });

    if (this.turnSnapshots) {
      await this.turnSnapshots
        .beginTurn({ sessionId, userMessageId, workspace: workdir, userText: text })
        .catch((error) => console.warn(`[undo:${sessionId.slice(0, 8)}] snapshot start failed`, error));
    }

    // Persist + publish "generating" BEFORE launching the turn so a fast turn
    // cannot finish first and have its final "idle" overwritten by this write.
    await this.turns.markRunning(handle);

    void this.runTurn(
      runtime,
      sessionId,
      agent,
      prompt,
      controller,
      requestId,
      assistantMessageId,
      workdir,
      session.projectDir ?? null,
      { handle, userMessageId },
    ).finally(async () => {
      this.clearActiveTurn(sessionId, requestId);
      // Backstop: an exit path that skipped settle must not leave the session busy.
      await this.turns.release(handle);
      doneResolve();
    });

    return { requestId, messageId: assistantMessageId };
  }

  /** Unregisters a turn unless a newer one (steer) already replaced it. */
  private clearActiveTurn(sessionId: string, requestId: string): void {
    const current = this.activeTurns.get(sessionId);
    if (current && current.runId === requestId) {
      this.activeTurns.delete(sessionId);
    }
  }

  /** Kills ACP agent processes on daemon shutdown; no-op when the runtime never started. */
  async dispose(): Promise<void> {
    for (const turnState of this.turnStates.values()) {
      this.releaseTurnState(turnState);
    }
    if (!this.runtimePromise) {
      return;
    }
    const runtime = await this.runtimePromise.catch(() => null);
    await runtime?.processManager.shutdown();
  }

  getActiveGeneration(sessionId: string): { eventId: string; runId: string } | null {
    const active = this.activeTurns.get(sessionId);
    return active ? { eventId: active.eventId, runId: active.runId } : null;
  }

  async warmupAcpProcess(agentId: string, workdir?: string): Promise<void> {
    const runtime = await this.getRuntime();
    const agents = (await this.configPresenter.getAcpAgents()) as Array<{ id: string; name: string }>;
    const agent = agents.find((entry) => entry.id === agentId);
    if (!agent) {
      throw new Error(`ACP agent not found for model ${agentId}`);
    }

    await runtime.processManager.warmupProcess(agent as never, workdir);
  }

  async getAcpProcessConfigOptions(agentId: string, workdir?: string): Promise<AcpConfigState | null> {
    const runtime = await this.getRuntime();
    return runtime.processManager.getProcessConfigState(agentId, workdir) ?? null;
  }

  private toConnectionRef(handle: AcpProcessHandle) {
    return {
      id: `${handle.agentId}:${handle.workdir}`,
      agentId: handle.agentId,
      workdir: handle.workdir,
      protocolVersion: String(PROTOCOL_VERSION),
      capabilities: handle.agentCapabilities,
      authMethods: handle.authMethods,
      status: handle.status === "ready" ? "ready" : "error",
    };
  }

  async runAcpDebugAction(request: AcpDebugRequest): Promise<AcpDebugRunResult> {
    const runtime = await this.getRuntime();
    const acpProvider = unsafeCoerce<{ getProviderById(id: string): unknown }>(this.configPresenter).getProviderById(
      ACP_PROVIDER_ID,
    ) as { id: string } | undefined;
    return runAcpDebugAction({
      request,
      provider: { id: acpProvider?.id ?? ACP_PROVIDER_ID },
      getAcpAgents: () => this.configPresenter.getAcpAgents() as Promise<Array<{ id: string; name: string }>>,
      processManager: runtime.processManager,
      sessionManager: runtime.sessionManager,
      sessionPersistence: runtime.sessionPersistence,
      toConnectionRef: (handle) => this.toConnectionRef(handle),
    });
  }

  async getAcpAgentDiagnostics(agentId: string, workdir?: string | null): Promise<AcpAgentDiagnostics> {
    const runtime = await this.getRuntime();
    return computeAcpDiagnostics(runtime.processManager, agentId, workdir);
  }

  private async getAgentById(agentId: string): Promise<{ id: string; name: string } | null> {
    const agents = (await this.configPresenter.getAcpAgents()) as Array<{ id: string; name: string }>;
    return agents.find((a) => a.id === agentId) ?? null;
  }

  async prepareAcpSession(conversationId: string, agentId: string, workdir: string): Promise<void> {
    const runtime = await this.getRuntime();
    const agent = await this.getAgentById(agentId);
    if (!agent) {
      throw new Error(`ACP agent not found: ${agentId}`);
    }

    const requestedWorkdir = workdir?.trim();
    const persistedWorkdir =
      requestedWorkdir && runtime.sessionPersistence.isWorkdirUsable(requestedWorkdir) ? requestedWorkdir : null;
    const normalizedWorkdir = runtime.sessionPersistence.resolveWorkdir(persistedWorkdir);

    await runtime.sessionPersistence.updateWorkdir(conversationId, agent.id, persistedWorkdir);

    try {
      await runtime.sessionManager.getOrCreateSession(
        conversationId,
        agent as never,
        {
          onSessionUpdate: () => {},
          onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
          onElicitation: async () => ({ action: "decline" }),
        },
        normalizedWorkdir,
        persistedWorkdir,
      );
    } catch (error) {
      if (isAuthRequiredError(error)) {
        // The dispatcher swallows draft-prep failures; the event is what makes
        // them actionable in the UI.
        this.eventPublisher.publish("acp.auth.required", {
          sessionId: conversationId,
          agentId,
          workdir: normalizedWorkdir,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      throw error;
    }

    try {
      const configState = await this.getAcpSessionConfigOptions(conversationId);
      if (configState) {
        this.eventPublisher.publish("sessions.acp.configOptions.ready", {
          conversationId,
          agentId,
          workdir: normalizedWorkdir,
          configState,
          version: 1,
        });
      }
    } catch (error) {
      console.warn(`[ACP] Failed to publish config options after prepareSession:`, error);
    }
  }

  async setAcpWorkdir(conversationId: string, agentId: string, workdir: string | null): Promise<void> {
    const runtime = await this.getRuntime();
    const requestedWorkdir = workdir?.trim() ? workdir.trim() : null;
    const trimmed =
      requestedWorkdir && runtime.sessionPersistence.isWorkdirUsable(requestedWorkdir) ? requestedWorkdir : null;

    const existing = await runtime.sessionPersistence.getSessionData(conversationId, agentId);
    const previous = existing?.workdir ?? null;
    await runtime.sessionPersistence.updateWorkdir(conversationId, agentId, trimmed);
    const previousResolved = runtime.sessionPersistence.resolveWorkdir(previous);
    const nextResolved = runtime.sessionPersistence.resolveWorkdir(trimmed);
    if (previousResolved !== nextResolved) {
      try {
        this.forgetSessionCursors(runtime, conversationId);
        await runtime.sessionManager.clearSession(conversationId);
      } catch {
        // best-effort cleanup
      }
    }
  }

  /**
   * Drop cached fork cursors for a conversation whose agent session is being
   * cleared or recreated: cursors belong to the old agent session and cannot
   * be forked from the new one.
   */
  private forgetSessionCursors(runtime: AcpRuntime, conversationId: string): void {
    this.sessionCursors.delete(conversationId);
    this.turnAnchors.delete(conversationId);
    const agentSessionId = runtime.sessionManager.getSession(conversationId)?.sessionId;
    if (agentSessionId) {
      this.contentMapper.forgetSession(agentSessionId);
    }
  }

  async getAcpWorkdir(conversationId: string, agentId: string): Promise<string> {
    const runtime = await this.getRuntime();
    return runtime.sessionPersistence.getWorkdir(conversationId, agentId);
  }

  async clearAcpSession(sessionId: string): Promise<void> {
    const runtime = await this.getRuntime();
    try {
      this.forgetSessionCursors(runtime, sessionId);
      await runtime.sessionManager.clearSession(sessionId);
    } catch {
      // best-effort cleanup
    }
  }

  async getAcpSessionModes(conversationId: string): Promise<{
    current: string;
    available: Array<{ id: string; name: string; description: string }>;
  } | null> {
    const runtime = await this.getRuntime();
    const session = runtime.sessionManager.getSession(conversationId);
    if (!session) {
      return null;
    }

    const { getLegacyModeState } = await import("@argos/acp-runtime");
    const legacyModeState = getLegacyModeState(session.configState);
    if (legacyModeState) {
      return {
        current: legacyModeState.currentModeId ?? session.currentModeId ?? "default",
        available: legacyModeState.availableModes,
      };
    }

    return {
      current: session.currentModeId ?? "default",
      available: session.availableModes ?? [],
    };
  }

  async setAcpSessionMode(conversationId: string, modeId: string): Promise<void> {
    const runtime = await this.getRuntime();
    const session = runtime.sessionManager.getSession(conversationId);
    if (!session) {
      throw new Error(`ACP session not found: ${conversationId}`);
    }

    await session.connection.agent.request(acpMethods.agent.session.setMode, {
      sessionId: session.sessionId,
      modeId,
    });
    session.currentModeId = modeId;
    session.configState =
      (await import("@argos/acp-runtime")).updateAcpConfigStateValue(
        session.configState,
        "__acp_legacy_mode__",
        modeId,
      ) ?? session.configState;
    runtime.processManager.updateBoundProcessMode(conversationId, modeId);
  }

  async getAcpProcessModes(
    agentId: string,
    workdir?: string,
  ): Promise<{
    availableModes?: Array<{ id: string; name: string; description: string }>;
    currentModeId?: string;
  } | null> {
    const runtime = await this.getRuntime();
    return runtime.processManager.getProcessModes(agentId, workdir) ?? null;
  }

  async setAcpPreferredProcessMode(agentId: string, modeId: string): Promise<void> {
    const runtime = await this.getRuntime();
    const agent = await this.getAgentById(agentId);
    if (!agent) {
      return;
    }
    try {
      await runtime.processManager.setPreferredMode(agent as never, "", modeId);
    } catch (error) {
      console.warn(`[ACP] Failed to set preferred mode "${modeId}" for agent ${agentId}:`, error);
    }
  }

  async resolveAgentPermission(requestId: string, granted: boolean): Promise<void> {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending) {
      return;
    }

    this.pendingPermissions.delete(requestId);
    pending.resolve(this.pickPermissionResponse(pending.options, granted));
  }

  private async runTurn(
    runtime: AcpRuntime,
    sessionId: string,
    agent: { id: string; name: string },
    prompt: SendMessageInput,
    controller: AbortController,
    requestId: string,
    assistantMessageId: string,
    workdir?: string,
    projectDir?: string | null,
    turn?: { handle: TurnHandle; userMessageId: string | null },
  ): Promise<void> {
    // Direct callers (tests) run without a reservation: adopt or create one so
    // the turn still settles and drains through the coordinator.
    const handle = turn?.handle ?? this.turns.current(sessionId) ?? this.turns.begin(sessionId);
    const turnState: AcpTurnState = {
      sessionId,
      requestId,
      messageId: assistantMessageId,
      handle,
      userMessageId: turn?.userMessageId ?? null,
      agentName: agent.name || agent.id,
      blocks: [],
      lastPersistAt: 0,
      persistTimer: null,
    };
    this.turnStates.set(assistantMessageId, turnState);
    const blocks = turnState.blocks;
    let planRevision = 0;
    let reasoningStartTime: number | undefined;
    let lastUsage: {
      used: number;
      size: number;
      cost?: schema.Cost | null;
      meta?: Record<string, unknown> | null;
    } | null = null;
    try {
      for await (const notification of runtime.runPromptTurn({
        conversationId: sessionId,
        agent: agent as never,
        prompt,
        workdir,
        projectDir,
        onPermission: (params) => this.handlePermissionRequest(sessionId, assistantMessageId, requestId, params),
        onElicitation: (params) => this.handleElicitationRequest(sessionId, assistantMessageId, requestId, params),
        onElicitationComplete: (elicitationId) => void this.notifyAcpElicitationComplete(elicitationId, sessionId),
      })) {
        if (controller.signal.aborted) {
          break;
        }

        this.recordTurnAnchor(sessionId, assistantMessageId, notification);
        const mapped = this.contentMapper.map(notification);
        if (mapped.promptSuggestions !== undefined) {
          // Empty array is a valid update: it withdraws the current suggestions.
          this.publishPromptSuggestions(sessionId, assistantMessageId, mapped.promptSuggestions);
        }
        if (mapped.cursors !== undefined) {
          // Only forkable cursors are actionable for the UI fork affordance.
          this.sessionCursors.set(
            sessionId,
            mapped.cursors.filter((cursor) => cursor.forkable),
          );
        }
        if (mapped.sessionInfo?.title) {
          this.deps.onAgentTitle?.(sessionId, mapped.sessionInfo.title);
        }
        if (mapped.usage) {
          lastUsage = mapped.usage;
        }

        // An empty array is meaningful: `plan_removed` clears the plan.
        if (mapped.planEntries) {
          const removed = mapped.planEntries.length === 0;
          const plan = mapped.planEntries
            .map((entry) => ({ step: (entry.content ?? "").trim(), status: normalizePlanStatus(entry.status) }))
            .filter((item) => item.step.length > 0);
          if (plan.length > 0 || removed) {
            planRevision += 1;
            this.eventPublisher.publish("chat.plan.updated", {
              sessionId,
              messageId: assistantMessageId,
              plan,
              revision: planRevision,
              updatedAt: new Date().toISOString(),
            });
          }
        }

        const now = Date.now();
        let reasoningAppeared = false;
        for (const block of mapped.blocks) {
          if (block.type === "plan") {
            continue;
          }
          const last = blocks.at(-1);
          if (block.type === "content" && last?.type === "content") {
            last.content = `${last.content ?? ""}${block.content ?? ""}`;
          } else if (block.type === "reasoning_content" && last?.type === "reasoning_content") {
            last.content = `${last.content ?? ""}${block.content ?? ""}`;
            reasoningAppeared = true;
          } else if (block.type === "reasoning_content") {
            if (reasoningStartTime === undefined) {
              reasoningStartTime = mapped.reasoningStartTime ?? now;
            }
            blocks.push(block);
            reasoningAppeared = true;
          } else if (block.type === "content") {
            blocks.push({ type: "content", content: block.content ?? "", status: "loading", timestamp: now });
          } else {
            blocks.push(block);
          }
        }
        // Close the reasoning window when a chunk that is NOT reasoning arrives
        // after reasoning started (text/tool/action means the thought stream ended).
        if (reasoningStartTime !== undefined && !reasoningAppeared && mapped.blocks.some((b) => b.type !== "plan")) {
          const lastReasoning = [...blocks].reverse().find((b) => b.type === "reasoning_content");
          if (lastReasoning && typeof lastReasoning.reasoning_time !== "object") {
            lastReasoning.reasoning_time = { start: reasoningStartTime, end: now };
          }
          reasoningStartTime = undefined;
        }

        this.publishTurnSnapshot(turnState);
      }

      // Stop partial persistence before the final write so a trailing flush
      // can never overwrite the finalized content.
      this.releaseTurnState(turnState);
      const replyBlocks = blocks.map((b) => (b.type === "content" ? { ...b, status: "success" } : b));
      const fileChanges = summarizeFileChangesFromBlocks(replyBlocks as Array<Record<string, unknown>>, workdir);
      if (fileChanges.files.length > 0) {
        replyBlocks.push({
          type: "file_changes",
          status: "success",
          timestamp: Date.now(),
          file_changes: fileChanges,
        });
      }
      const usageMetadata = lastUsage ? { usage: lastUsage } : {};
      // Close an unclosed reasoning window (turn ended while still thinking).
      if (reasoningStartTime !== undefined) {
        const lastReasoning = [...replyBlocks].reverse().find((b) => b.type === "reasoning_content");
        if (lastReasoning && typeof lastReasoning.reasoning_time !== "object") {
          lastReasoning.reasoning_time = { start: reasoningStartTime, end: Date.now() };
        }
      }
      // Per-turn id: after a steer detach, a late settle must close its own
      // undo snapshot, not the steer turn's.
      if (this.turnSnapshots && turnState.userMessageId) {
        await this.turnSnapshots
          .endTurn({ sessionId, userMessageId: turnState.userMessageId })
          .catch((error) => console.warn(`[undo:${sessionId.slice(0, 8)}] snapshot end failed`, error));
      }
      await this.sessionRepository.finalizeAssistantMessage(
        assistantMessageId,
        replyBlocks,
        JSON.stringify({ model: agent.id, provider: "acp", ...usageMetadata }),
      );
      if (lastUsage) {
        const costAmount =
          typeof lastUsage.cost?.amount === "number" && Number.isFinite(lastUsage.cost.amount)
            ? lastUsage.cost.amount
            : null;
        this.sessionRepository.upsertUsageStat({
          messageId: assistantMessageId,
          sessionId,
          providerId: "acp",
          modelId: agent.id,
          usageDate: usageDateKey(Date.now()),
          // ACP `usage_update` carries cumulative context `used`/`size`, not
          // per-turn token splits. Token fields stay 0 (the aggregator excludes
          // ACP rows from services/breakdown anyway); the reported cost is the
          // only value that is meaningful to persist.
          inputTokens: 0,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
          costUsd: costAmount,
          costSource: costAmount !== null ? "reported" : "none",
          createdAt: Date.now(),
        });
      }

      this.eventPublisher.publish("chat.stream.updated", {
        kind: "snapshot",
        requestId,
        sessionId,
        messageId: assistantMessageId,
        updatedAt: Date.now(),
        blocks: replyBlocks,
      });
      this.eventPublisher.publish("chat.stream.completed", {
        requestId,
        sessionId,
        messageId: assistantMessageId,
        completedAt: Date.now(),
      });
      // Unregister the turn before settling: settle drains the pending queue,
      // and the drain's sendMessage would otherwise hit the single-flight
      // guard. Settle writes done/idle and skips the drain after STOP/steer;
      // it is a no-op for a turn that a steer already detached.
      this.clearActiveTurn(sessionId, requestId);
      await this.turns.settle(handle, { ok: true });
    } catch (error) {
      this.releaseTurnState(turnState);
      const errorMsg = error instanceof Error ? error.message : String(error);
      if (isAuthRequiredError(error)) {
        // Surface an actionable auth state instead of a raw JSON-RPC string.
        const agentId = agent?.id ?? "";
        const processHandle = runtime.processManager.listProcesses().find((candidate) => candidate.agentId === agentId);
        this.eventPublisher.publish("acp.auth.required", {
          sessionId,
          agentId,
          workdir: processHandle?.workdir ?? null,
          message: errorMsg,
        });
        const friendly = `This agent requires sign-in. Open "Sign in" to authenticate (${agent?.name ?? agentId}).`;
        await this.sessionRepository.setMessageError(
          assistantMessageId,
          [{ type: "error", content: friendly, status: "error", timestamp: Date.now() }],
          JSON.stringify({ model: agent?.id ?? "", provider: "acp", authRequired: true }),
        );
        this.eventPublisher.publish("chat.stream.failed", {
          requestId,
          sessionId,
          messageId: assistantMessageId,
          failedAt: Date.now(),
          error: friendly,
        });
        this.clearActiveTurn(sessionId, requestId);
        await this.turns.settle(handle, { ok: false, reason: "auth-required" });
        return;
      }
      const errorDetails = describeErrorDetails(error);
      console.error(`[acp] turn failed session=${sessionId} agent=${agent?.id ?? "unknown"}: ${errorDetails}`);
      await this.sessionRepository.setMessageError(
        assistantMessageId,
        withErrorBlock(blocks, errorMsg),
        JSON.stringify({
          model: agent.id,
          provider: "acp",
          error: { message: errorMsg, details: errorDetails, occurredAt: Date.now() },
        }),
      );
      this.eventPublisher.publish("chat.stream.failed", {
        requestId,
        sessionId,
        messageId: assistantMessageId,
        failedAt: Date.now(),
        error: errorMsg,
      });
      this.clearActiveTurn(sessionId, requestId);
      await this.turns.settle(handle, { ok: false, reason: "generation-failed" });
    } finally {
      // Backstop: if persisting the result threw before settle ran, the turn
      // must still be released or the session would stay busy forever.
      await this.turns.release(handle);
    }
  }

  private pickPermissionResponse(
    options: Array<schema.PermissionOption>,
    granted: boolean,
  ): schema.RequestPermissionResponse {
    const preferredKinds = granted
      ? (["allow_once", "allow_always"] as const)
      : (["reject_once", "reject_always"] as const);
    const option = preferredKinds.map((kind) => options.find((candidate) => candidate.kind === kind)).find(Boolean);
    return option
      ? { outcome: { outcome: "selected", optionId: option.optionId } }
      : { outcome: { outcome: "cancelled" } };
  }

  private async handlePermissionRequest(
    sessionId: string,
    messageId: string,
    requestId: string,
    params: schema.RequestPermissionRequest,
  ): Promise<schema.RequestPermissionResponse> {
    if ((await this.sessionRepository.getPermissionMode(sessionId)) === "full_access") {
      return this.pickPermissionResponse(params.options, true);
    }

    const toolCallId = params.toolCall.toolCallId;
    const toolName = params.toolCall.title?.trim() || toolCallId;
    const toolArgs = params.toolCall.rawInput ? JSON.stringify(params.toolCall.rawInput) : "";
    const turnState = this.turnStates.get(messageId);
    const agentName = turnState?.agentName ?? "The agent";
    const block = this.addActionBlock(sessionId, requestId, messageId, {
      id: toolCallId,
      type: "action",
      action_type: "tool_call_permission",
      content: `${agentName} requests permission to run ${toolName}.`,
      status: "pending",
      timestamp: Date.now(),
      tool_call: { id: toolCallId, name: toolName, params: toolArgs },
      extra: { needsUserAction: true, permissionRequestId: toolCallId, providerId: ACP_PROVIDER_ID },
    });

    return await new Promise<schema.RequestPermissionResponse>((resolve) => {
      this.pendingPermissions.set(toolCallId, {
        sessionId,
        toolCallId,
        options: params.options,
        resolve: (response) => {
          const granted =
            response.outcome.outcome === "selected" &&
            params.options.some(
              (option) =>
                option.optionId === (response.outcome as { optionId?: string }).optionId &&
                option.kind.startsWith("allow"),
            );
          this.settleActionBlock(messageId, block, granted ? "granted" : "denied");
          resolve(response);
        },
      });
    });
  }

  /**
   * Surface a session-scoped form elicitation as a pending chat action block
   * and wait for the user's answer. The runtime only forwards session-scoped
   * form requests here; URL/request-scoped/custom modes are declined upstream.
   */
  private async handleElicitationRequest(
    sessionId: string,
    messageId: string,
    requestId: string,
    params: schema.CreateElicitationRequest,
  ): Promise<schema.CreateElicitationResponse> {
    if (params.mode === "url") {
      return this.handleUrlElicitationRequest(sessionId, messageId, requestId, params);
    }
    if (params.mode !== "form") {
      return { action: "decline" };
    }
    const requestedSchema = (params as { requestedSchema?: schema.ElicitationSchema }).requestedSchema;
    if (!requestedSchema) {
      return { action: "decline" };
    }
    const toolCallId = (params as { toolCallId?: string | null }).toolCallId ?? null;
    const elicitationRequestId = crypto.randomUUID();
    const block = this.addActionBlock(sessionId, requestId, messageId, {
      id: elicitationRequestId,
      type: "action",
      action_type: "elicitation_request",
      content: params.message,
      status: "pending",
      timestamp: Date.now(),
      extra: {
        needsUserAction: true,
        elicitationRequestId,
        providerId: ACP_PROVIDER_ID,
        elicitationPayload: JSON.stringify({
          mode: "form",
          message: params.message,
          title: requestedSchema.title ?? null,
          description: requestedSchema.description ?? null,
          properties: requestedSchema.properties ?? {},
          required: requestedSchema.required ?? [],
          toolCallId,
        }),
      },
    });

    return await new Promise<schema.CreateElicitationResponse>((resolve) => {
      this.pendingElicitations.set(elicitationRequestId, {
        sessionId,
        resolve: (response) => {
          this.settleActionBlock(messageId, block, response.action === "accept" ? "success" : "denied");
          resolve(response);
        },
      });
    });
  }

  /**
   * URL-mode elicitation: direct the user to the agent-provided URL and wait
   * for their answer or the agent's `elicitation/complete` notification.
   */
  private async handleUrlElicitationRequest(
    sessionId: string,
    messageId: string,
    requestId: string,
    params: schema.CreateElicitationRequest,
  ): Promise<schema.CreateElicitationResponse> {
    const elicitationRequestId = crypto.randomUUID();
    const now = Date.now();
    const rawUrl = (params as { url?: unknown }).url;
    const url = typeof rawUrl === "string" ? rawUrl : "";
    const rawAgentElicitationId = (params as { elicitationId?: unknown }).elicitationId;
    const agentElicitationId = typeof rawAgentElicitationId === "string" ? rawAgentElicitationId : null;
    const toolCallId = (params as { toolCallId?: string | null }).toolCallId ?? null;
    const block = this.addActionBlock(sessionId, requestId, messageId, {
      id: elicitationRequestId,
      type: "action",
      action_type: "elicitation_request",
      content: params.message,
      status: "pending",
      timestamp: now,
      extra: {
        needsUserAction: true,
        elicitationRequestId,
        providerId: ACP_PROVIDER_ID,
        elicitationPayload: JSON.stringify({
          mode: "url",
          message: params.message,
          url,
          elicitationId: agentElicitationId,
          toolCallId,
        }),
      },
    });

    return await new Promise<schema.CreateElicitationResponse>((resolve) => {
      this.pendingElicitations.set(elicitationRequestId, {
        sessionId,
        agentElicitationId,
        resolve: (response) => {
          this.settleActionBlock(messageId, block, response.action === "accept" ? "success" : "denied");
          resolve(response);
        },
      });
    });
  }

  /**
   * Appends a user-action block to the running turn and publishes the merged
   * snapshot. Clients replace a message's blocks with each snapshot, so
   * publishing the action block alone would wipe the streamed content.
   */
  private addActionBlock(
    sessionId: string,
    requestId: string,
    messageId: string,
    block: Record<string, unknown>,
  ): Record<string, unknown> {
    const turnState = this.turnStates.get(messageId);
    if (turnState) {
      turnState.blocks.push(block);
      this.publishTurnSnapshot(turnState, { persistNow: true });
      this.updateWaitingForUser(turnState);
      return block;
    }
    // No live turn state (should not happen): fall back to a standalone snapshot.
    this.eventPublisher.publish("chat.stream.updated", {
      kind: "snapshot",
      requestId,
      sessionId,
      messageId,
      updatedAt: Date.now(),
      blocks: [block],
    });
    return block;
  }

  /** Marks a user-action block as answered so later snapshots stop prompting. */
  private settleActionBlock(
    messageId: string,
    block: Record<string, unknown>,
    status: "granted" | "denied" | "success",
  ): void {
    block.status = status;
    const extra = block.extra as Record<string, unknown> | undefined;
    if (extra) {
      extra.needsUserAction = false;
    }
    const turnState = this.turnStates.get(messageId);
    if (turnState?.blocks.includes(block)) {
      this.publishTurnSnapshot(turnState, { persistNow: true });
      this.updateWaitingForUser(turnState);
    }
  }

  /** The session reads `blocked` while any prompt of the turn is unanswered. */
  private updateWaitingForUser(turnState: AcpTurnState): void {
    const waiting = turnState.blocks.some((block) => block.type === "action" && block.status === "pending");
    this.turns
      .setWaitingForUser(turnState.handle, waiting)
      .catch((error: unknown) => console.warn(`[acp:${turnState.sessionId.slice(0, 8)}] status write failed`, error));
  }

  /**
   * Publishes the turn's blocks and persists them at most once per second
   * (leading edge + one trailing flush), so a crash keeps partial output.
   * Mirrors the Pi port's persistSnapshotBlocksThrottled.
   */
  private publishTurnSnapshot(turnState: AcpTurnState, options?: { persistNow?: boolean }): void {
    const now = Date.now();
    this.eventPublisher.publish("chat.stream.updated", {
      kind: "snapshot",
      requestId: turnState.requestId,
      sessionId: turnState.sessionId,
      messageId: turnState.messageId,
      updatedAt: now,
      blocks: turnState.blocks,
    });
    if (options?.persistNow || now - turnState.lastPersistAt >= SNAPSHOT_PERSIST_MIN_INTERVAL_MS) {
      this.persistTurnBlocks(turnState);
      return;
    }
    if (turnState.persistTimer) {
      return;
    }
    turnState.persistTimer = setTimeout(
      () => {
        turnState.persistTimer = null;
        // Skip once the turn settled: the final write already happened.
        if (this.turnStates.get(turnState.messageId) === turnState) {
          this.persistTurnBlocks(turnState);
        }
      },
      SNAPSHOT_PERSIST_MIN_INTERVAL_MS - (now - turnState.lastPersistAt),
    );
  }

  private persistTurnBlocks(turnState: AcpTurnState): void {
    if (turnState.persistTimer) {
      clearTimeout(turnState.persistTimer);
      turnState.persistTimer = null;
    }
    turnState.lastPersistAt = Date.now();
    // Best-effort: a failed partial write must never break the live stream.
    try {
      void this.sessionRepository
        .updateAssistantContent?.(turnState.messageId, turnState.blocks)
        ?.catch((error: unknown) => console.error("[acp] partial persist failed", error));
    } catch (error) {
      console.error("[acp] partial persist failed", error);
    }
  }

  private releaseTurnState(turnState: AcpTurnState): void {
    if (turnState.persistTimer) {
      clearTimeout(turnState.persistTimer);
      turnState.persistTimer = null;
    }
    if (this.turnStates.get(turnState.messageId) === turnState) {
      this.turnStates.delete(turnState.messageId);
    }
  }

  /** Resolve a pending URL-mode elicitation as accepted (agent reported completion). */
  async notifyAcpElicitationComplete(elicitationId: string, sessionId?: string): Promise<boolean> {
    for (const [id, pending] of this.pendingElicitations) {
      if (pending.agentElicitationId !== elicitationId) {
        continue;
      }
      // Agents pick their own ids: only the issuing session may complete it.
      if (sessionId !== undefined && pending.sessionId !== sessionId) {
        continue;
      }
      this.pendingElicitations.delete(id);
      pending.resolve({ action: "accept" });
      return true;
    }
    return false;
  }

  private publishPromptSuggestions(sessionId: string, messageId: string, suggestions: Array<string>): void {
    this.eventPublisher.publish("chat.promptSuggestions.updated", {
      sessionId,
      messageId,
      suggestions,
      updatedAt: Date.now(),
    });
  }

  async steerActiveTurn(sessionId: string, content: string | SendMessageInput): Promise<void> {
    const interrupted = this.activeTurns.get(sessionId);
    const interruptedTurn = this.turns.current(sessionId);
    // The interrupted turn's settle must not drain the queue: the steer input
    // is the next turn, and a drained item would take its slot.
    this.turns.suppressDrain(sessionId);
    await this.interruptActiveTurn(sessionId);
    // The aborted turn had 4s to settle. If it still hasn't, detach it so the
    // steer turn can start. Its late settle is then ignored by the
    // coordinator (no status write, no drain) and its local cleanup is
    // runId-guarded.
    if (interrupted && this.activeTurns.get(sessionId) === interrupted) {
      this.activeTurns.delete(sessionId);
    }
    if (interruptedTurn && this.turns.isCurrent(interruptedTurn)) {
      this.turns.detach(interruptedTurn);
    }
    await this.sendMessage(sessionId, content);
  }

  /**
   * Non-destructively interrupts the in-flight ACP prompt for a session so a new
   * turn can follow (used by steer). Unlike {@link cancelGeneration}, this does
   * NOT tear down the session or unbind the agent process: it asks the agent to
   * cancel the active `session/prompt` request, aborts local streaming, and
   * waits for the turn to settle before returning.
   */
  private async interruptActiveTurn(sessionId: string): Promise<void> {
    const active = this.activeTurns.get(sessionId);
    if (!active) {
      return;
    }

    active.controller.abort();

    for (const [toolCallId, pending] of this.pendingPermissions) {
      if (pending.sessionId !== sessionId) {
        continue;
      }
      this.pendingPermissions.delete(toolCallId);
      pending.resolve({ outcome: { outcome: "cancelled" } });
    }

    for (const [elicitationRequestId, pending] of this.pendingElicitations) {
      if (pending.sessionId !== sessionId) {
        continue;
      }
      this.pendingElicitations.delete(elicitationRequestId);
      pending.resolve({ action: "cancel" });
    }

    try {
      const runtime = await this.getRuntime();
      const session = runtime.sessionManager.getSession(sessionId);
      if (session) {
        await session.connection.agent.notify(acpMethods.agent.session.cancel, {
          sessionId: session.sessionId,
        } as schema.CancelNotification);
      }
    } catch (error) {
      console.warn("[ACP] Failed to send session/cancel for steer:", error);
    }

    await Promise.race([active.donePromise, Bun.sleep(4000)]).catch(() => {});
  }

  /** Forkable cursors announced by the agent for this conversation. */
  async getAcpSessionCursors(conversationId: string): Promise<Array<AcpCursorEntry>> {
    return this.sessionCursors.get(conversationId) ?? [];
  }

  /** Resolve the bound process + agent-side session id for a conversation, or null when unbound. */
  private async getBoundAcpSession(
    conversationId: string,
  ): Promise<{ handle: AcpProcessHandle; agentId: string; acpSessionId: string } | null> {
    try {
      const runtime = await this.getRuntime();
      const handle = runtime.processManager.getBoundProcess(conversationId);
      if (!handle) {
        return null;
      }
      const agentId = handle.agentId;
      const bound = await runtime.sessionPersistence.getSessionData(conversationId, agentId);
      if (!bound?.sessionId) {
        return null;
      }
      return { handle, agentId, acpSessionId: bound.sessionId };
    } catch {
      return null;
    }
  }

  /**
   * Best-effort `session/setTitle` so the agent's own transcript reflects the
   * Argos conversation title. Never fails the local rename.
   */
  async pushAcpSessionTitle(conversationId: string, title: string): Promise<void> {
    const bound = await this.getBoundAcpSession(conversationId);
    if (!bound) {
      return;
    }
    // `session/set_title` is capability-gated (`sessionCapabilities.title`).
    if (!bound.handle.capabilitySnapshot?.supports.sessionTitle) {
      return;
    }
    try {
      await bound.handle.connection.agent.request(acpMethods.agent.session.setTitle, {
        sessionId: bound.acpSessionId,
        title,
      });
    } catch (error) {
      console.warn(`[ACP] session/setTitle failed for conversation ${conversationId}:`, error);
    }
  }

  /** Best-effort agent-side archive/unarchive, gated on the agent's `archive` capability. */
  async archiveAcpSession(conversationId: string, archived: boolean): Promise<void> {
    const bound = await this.getBoundAcpSession(conversationId);
    if (!bound) {
      return;
    }
    if (!bound.handle.capabilitySnapshot?.supports.sessionArchive) {
      return;
    }
    try {
      await bound.handle.connection.agent.request(
        archived ? acpMethods.agent.session.archive : acpMethods.agent.session.unarchive,
        { sessionId: bound.acpSessionId },
      );
    } catch (error) {
      console.warn(`[ACP] session archive/unarchive failed for conversation ${conversationId}:`, error);
    }
  }

  /** Query `session/status` (gated on the agent's `status` capability); null when unavailable. */
  async getAcpSessionStatus(conversationId: string): Promise<string | null> {
    const bound = await this.getBoundAcpSession(conversationId);
    if (!bound) {
      return null;
    }
    if (!bound.handle.capabilitySnapshot?.supports.sessionStatus) {
      return null;
    }
    try {
      const response = await bound.handle.connection.agent.request(acpMethods.agent.session.status, {
        sessionId: bound.acpSessionId,
      });
      const status = (response as { status?: unknown }).status;
      return typeof status === "string" ? status : null;
    } catch (error) {
      console.warn(`[ACP] session/status failed for conversation ${conversationId}:`, error);
      return null;
    }
  }

  /**
   * Fork the bound ACP session (at an announced cursor when given) into a new
   * conversation. The forked history lives agent-side; the new Argos
   * conversation starts empty and is bound to the new ACP session id.
   */
  async forkAcpSessionAtCursor(conversationId: string, cursorId?: string): Promise<SessionWithState> {
    const session = await this.sessionRepository.get(conversationId);
    if (!session) {
      throw new Error(`Session not found: ${conversationId}`);
    }
    const { agentId, acpSessionId, workdir } = await this.requestAgentFork(conversationId, cursorId);
    const forked = await this.sessionRepository.createForkedAcpSession({
      agentId,
      projectDir: workdir,
      title: `Fork: ${session.title}`,
      sourceSessionId: conversationId,
    });
    const runtime = await this.getRuntime();
    await runtime.sessionPersistence.saveSessionData(forked.id, agentId, acpSessionId, workdir, "idle", {
      forkedFrom: conversationId,
      forkedCursorId: cursorId ?? null,
    });
    return forked;
  }

  /**
   * Per-message fork that keeps agent context: resolves the forkable cursor
   * at the end of the turn that produced `targetMessageId`, forks the agent
   * session there, and copies the Argos transcript up to that message into
   * the new conversation (same shape as a plain copy-fork). Returns null when
   * no agent-side fork is possible — no announced cursor for that turn, no
   * bound process, or `session/fork` failed — so the caller can fall back to
   * a transcript-only copy.
   */
  async forkAcpSessionAtMessage(
    conversationId: string,
    targetMessageId: string,
    newTitle?: string,
  ): Promise<SessionWithState | null> {
    if (this.activeTurns.get(conversationId)?.eventId === targetMessageId) {
      return null;
    }
    const cursorId = this.resolveTurnCursor(conversationId, targetMessageId);
    if (!cursorId) {
      return null;
    }
    let agentFork: { agentId: string; acpSessionId: string; workdir: string };
    try {
      agentFork = await this.requestAgentFork(conversationId, cursorId);
    } catch (error) {
      console.warn(
        `[ACP] agent-side fork failed for ${conversationId} at ${targetMessageId}; copying transcript only:`,
        error,
      );
      return null;
    }
    const forked = await this.sessionRepository.forkSession(conversationId, targetMessageId, newTitle);
    const runtime = await this.getRuntime();
    await runtime.sessionPersistence.saveSessionData(
      forked.id,
      agentFork.agentId,
      agentFork.acpSessionId,
      agentFork.workdir,
      "idle",
      { forkedFrom: conversationId, forkedCursorId: cursorId },
    );
    return forked;
  }

  /** Track the tail of the reply, including updates that cannot anchor a fork. */
  private recordTurnAnchor(conversationId: string, assistantMessageId: string, notification: unknown): void {
    const update = (notification as { update?: Record<string, unknown> } | null)?.update;
    if (!update) {
      return;
    }
    let anchorId: unknown;
    switch (update.sessionUpdate) {
      // User-message ids are left out: a cursor there would fork before the
      // reply the Argos copy keeps, so the agent and transcript would disagree.
      case "agent_message_chunk":
      case "agent_thought_chunk":
        anchorId = update.messageId;
        break;
      case "tool_call":
      case "tool_call_update":
        anchorId = update.toolCallId;
        break;
      default:
        return;
    }
    if (typeof anchorId !== "string" || !anchorId) {
      this.turnAnchors.get(conversationId)?.delete(assistantMessageId);
      return;
    }
    let byMessage = this.turnAnchors.get(conversationId);
    if (!byMessage) {
      byMessage = new Map();
      this.turnAnchors.set(conversationId, byMessage);
    }
    byMessage.set(assistantMessageId, anchorId);
  }

  /** An earlier cursor would omit part of the reply kept by the copied transcript. */
  private resolveTurnCursor(conversationId: string, assistantMessageId: string): string | null {
    const anchorId = this.turnAnchors.get(conversationId)?.get(assistantMessageId);
    return anchorId
      ? (this.sessionCursors
          .get(conversationId)
          ?.findLast((cursor) => cursor.forkable && cursor.anchorId === anchorId && cursor.position === "after")
          ?.cursorId ?? null)
      : null;
  }

  /** Ask the bound agent to fork its session (at `cursorId` when given). */
  private async requestAgentFork(
    conversationId: string,
    cursorId?: string,
  ): Promise<{ agentId: string; acpSessionId: string; workdir: string }> {
    const session = await this.sessionRepository.get(conversationId);
    if (!session) {
      throw new Error(`Session not found: ${conversationId}`);
    }
    const agentId = session.modelId;
    const runtime = await this.getRuntime();
    const handle = runtime.processManager.getBoundProcess(conversationId);
    if (!handle) {
      throw new Error(`ACP agent process is not bound for conversation ${conversationId}`);
    }
    const bound = await runtime.sessionPersistence.getSessionData(conversationId, agentId);
    if (!bound?.sessionId) {
      throw new Error(`No bound ACP session for conversation ${conversationId}`);
    }
    const workdir = session.projectDir || (await runtime.sessionPersistence.getWorkdir(conversationId, agentId)) || "";

    // Preserve the session's config options across the fork when the agent
    // resolves them (`session/options`), best-effort.
    let configOptions: Array<schema.SessionConfigOption> | undefined;
    try {
      const options = await handle.connection.agent.request(acpMethods.agent.session.options, {
        cwd: workdir,
        sessionId: bound.sessionId,
      });
      const optionsView = options as { configOptions?: unknown };
      if (Array.isArray(optionsView.configOptions) && optionsView.configOptions.length > 0) {
        configOptions = optionsView.configOptions as Array<schema.SessionConfigOption>;
      }
    } catch (error) {
      console.warn(`[ACP] session/options pre-fetch failed for conversation ${conversationId}:`, error);
    }

    const response = (await handle.connection.agent.request(acpMethods.agent.session.fork, {
      sessionId: bound.sessionId,
      cursorId: cursorId ?? null,
      cwd: workdir,
      configOptions,
    })) as { sessionId: string };
    return { agentId, acpSessionId: response.sessionId, workdir };
  }

  async getAcpSessionCommands(conversationId: string): Promise<
    Array<{
      name: string;
      description: string;
      input?: { hint: string } | null;
    }>
  > {
    const session = await this.getSessionRecord(conversationId);
    if (!session) {
      return [];
    }
    return session.availableCommands ?? [];
  }

  async getAcpSessionConfigOptions(conversationId: string): Promise<AcpConfigState | null> {
    const hasOptions = (state: AcpConfigState | null | undefined): state is AcpConfigState =>
      Boolean(state?.options?.length);
    // The session's own state wins; when it is empty (e.g. a resumed session
    // whose resume response carried no config), the process bound to this
    // conversation is the authority — never a freshly warmed, unbound process,
    // whose initialize-only state is empty and would wipe the composer chips.
    const readBoundState = async (): Promise<AcpConfigState | null> => {
      const session = await this.getSessionRecord(conversationId);
      if (hasOptions(session?.configState)) {
        return session.configState;
      }
      const runtime = await this.getRuntime();
      const bound = runtime.processManager.getBoundProcess(conversationId)?.configState;
      return hasOptions(bound) ? bound : null;
    };

    const boundState = await readBoundState();
    if (boundState) {
      console.log(`[acp] getAcpSessionConfigOptions: in-memory session hit for ${conversationId}`);
      return boundState;
    }
    const session = await this.getSessionRecord(conversationId);
    if (session?.configState) {
      // Live session, just no options (yet): don't spawn another process.
      return session.configState;
    }

    // Fallback: the ACP session may not exist in memory (e.g. after daemon
    // restart). Derive the agent + workdir from the session record and read the
    // process-level config state from the warmed-up process instead.
    const sessionRow = await this.sessionRepository.get(conversationId);
    if (!sessionRow) {
      console.log(`[acp] getAcpSessionConfigOptions: no sessionRow for ${conversationId}`);
      return null;
    }
    const agentId = sessionRow.modelId || "";
    const workdir = sessionRow.projectDir || undefined;
    console.log(`[acp] getAcpSessionConfigOptions: fallback agent=${agentId} workdir=${workdir}`);
    if (!agentId) {
      return null;
    }
    try {
      // Ensure the process is warmed up first.
      await this.warmupAcpProcess(agentId, workdir);
      const runtime = await this.getRuntime();

      // Config options (including model selection) come from `session/new`, not
      // `initialize`. Create (or reuse) an ACP session to populate the config
      // state, then read it from the process handle.
      const agents = (await this.configPresenter.getAcpAgents()) as Array<{ id: string; name: string }>;
      const agent = agents.find((a) => a.id === agentId);
      if (agent) {
        await runtime.sessionManager.getOrCreateSession(
          conversationId,
          agent as never,
          {
            onSessionUpdate: () => {},
            onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
            onElicitation: async () => ({ action: "decline" }),
          },
          workdir ?? null,
        );
      }

      const state = (await readBoundState()) ?? runtime.processManager.getProcessConfigState(agentId, workdir) ?? null;
      console.log(
        `[acp] getAcpSessionConfigOptions: processConfigState=${state ? `${state.options?.length ?? 0} options` : "null"}`,
      );
      return state;
    } catch (error) {
      console.warn(`[acp] getAcpSessionConfigOptions: fallback failed:`, error);
      return null;
    }
  }

  async setAcpSessionConfigOption(
    conversationId: string,
    configId: string,
    value: string | boolean,
  ): Promise<AcpConfigState | null> {
    const runtime = await this.getRuntime();
    const session = runtime.sessionManager.getSession(conversationId);
    if (!session) {
      throw new Error(`ACP session not found: ${conversationId}`);
    }

    const option = getAcpConfigOption(session.configState, configId);
    if (!option) {
      throw new Error(`ACP config option "${configId}" is unavailable for conversation ${conversationId}`);
    }

    let nextConfigState: AcpConfigState | null = null;
    let lastRawOptions: unknown = undefined;
    if (configId === "__acp_legacy_mode__") {
      if (typeof value !== "string") {
        throw new Error("ACP legacy mode config option expects a string value");
      }
      await session.connection.agent.request(acpMethods.agent.session.setMode, {
        sessionId: session.sessionId,
        modeId: value,
      });
      session.currentModeId = value;
      nextConfigState = updateAcpConfigStateValue(session.configState, configId, value) ?? session.configState ?? null;
    } else if (configId === "__acp_legacy_model__") {
      if (typeof value !== "string") {
        throw new Error("ACP legacy model config option expects a string value");
      }
      const response = await session.connection.agent.request(acpMethods.agent.session.setConfigOption, {
        sessionId: session.sessionId,
        configId,
        value,
      });
      const normalizedResponse = normalizeAcpConfigState({
        configOptions: response.configOptions,
      });
      nextConfigState = hasAcpConfigStateData(normalizedResponse)
        ? (updateAcpConfigStateValue(session.configState, configId, value) ?? normalizedResponse)
        : (updateAcpConfigStateValue(session.configState, configId, value) ?? session.configState ?? null);
    } else {
      const response =
        typeof value === "boolean"
          ? await session.connection.agent.request(acpMethods.agent.session.setConfigOption, {
              sessionId: session.sessionId,
              configId,
              type: "boolean",
              value,
            })
          : await session.connection.agent.request(acpMethods.agent.session.setConfigOption, {
              sessionId: session.sessionId,
              configId,
              value,
            });

      lastRawOptions = response.configOptions;
      const normalizedResponse = normalizeAcpConfigState({
        configOptions: response.configOptions,
      });
      nextConfigState = hasAcpConfigStateData(normalizedResponse)
        ? normalizedResponse
        : (updateAcpConfigStateValue(session.configState, configId, value) ?? session.configState ?? null);
    }

    if (!nextConfigState) {
      return null;
    }

    session.configState = nextConfigState;

    const legacyModeState = getLegacyModeState(nextConfigState);
    if (legacyModeState) {
      session.availableModes = legacyModeState.availableModes;
      session.currentModeId = legacyModeState.currentModeId ?? session.currentModeId;
    }

    const updated = runtime.processManager.updateBoundProcessConfigState(conversationId, nextConfigState);
    if (!updated) {
      console.warn(
        `[ACP] Bound process not found for conversation ${conversationId} while setting config option "${configId}".`,
      );
    }

    // Remember the user's choice so a re-created agent session (session/new
    // with remembered configOptions) starts from it rather than the options
    // captured at creation time. Legacy mode/model shims are not real agent
    // config ids and are never replayed.
    if (configId !== "__acp_legacy_mode__" && configId !== "__acp_legacy_model__") {
      try {
        await this.rememberConfigOptionValue(runtime, conversationId, session.agentId, configId, value, lastRawOptions);
      } catch (error) {
        console.warn(`[ACP] Failed to persist config option "${configId}" for ${conversationId}:`, error);
      }
    }

    return nextConfigState;
  }

  /**
   * Persist the new value into `acp_sessions.metadata.configOptions`: the
   * agent's full option list when the set response carried one, otherwise the
   * previously remembered list with this option's `currentValue` updated.
   */
  private async rememberConfigOptionValue(
    runtime: AcpRuntime,
    conversationId: string,
    agentId: string,
    configId: string,
    value: string | boolean,
    rawOptions: unknown,
  ): Promise<void> {
    let options: Array<Record<string, unknown>>;
    if (Array.isArray(rawOptions) && rawOptions.length > 0) {
      options = rawOptions as Array<Record<string, unknown>>;
    } else {
      const persisted = await runtime.sessionPersistence.getSessionData(conversationId, agentId);
      const remembered = (persisted?.metadata as Record<string, unknown> | null | undefined)?.["configOptions"];
      options = Array.isArray(remembered) ? [...(remembered as Array<Record<string, unknown>>)] : [];
    }
    let found = false;
    options = options.map((option) => {
      if (option && typeof option === "object" && option.id === configId) {
        found = true;
        return { ...option, currentValue: value };
      }
      return option;
    });
    if (!found) {
      options.push({ id: configId, currentValue: value });
    }
    await runtime.sessionPersistence.mergeMetadata(conversationId, agentId, { configOptions: options });
  }

  async cancelGeneration(sessionId: string): Promise<void> {
    const active = this.activeTurns.get(sessionId);
    if (active) {
      active.controller.abort();
    }
    // STOP must not auto-send queued work: suppress the pending-input drain
    // that this turn's settle would otherwise fire.
    this.turns.suppressDrain(sessionId);
    for (const [toolCallId, pending] of this.pendingPermissions) {
      if (pending.sessionId !== sessionId) {
        continue;
      }
      this.pendingPermissions.delete(toolCallId);
      pending.resolve({ outcome: { outcome: "cancelled" } });
    }
    for (const [elicitationRequestId, pending] of this.pendingElicitations) {
      if (pending.sessionId !== sessionId) {
        continue;
      }
      this.pendingElicitations.delete(elicitationRequestId);
      pending.resolve({ action: "cancel" });
    }
    try {
      const runtime = await this.getRuntime();
      this.forgetSessionCursors(runtime, sessionId);
      await runtime.sessionManager.clearSession(sessionId);
    } catch {
      // best-effort cleanup
    }
  }

  async purgeAcpSessionData(sessionId: string): Promise<void> {
    // Best-effort: stop any active turn first so the binding cannot be
    // re-created mid-purge, then delete the durable `acp_sessions` rows.
    // Row deletion failures propagate: a binding left behind would keep the
    // ACP uninstall guard stuck permanently.
    const runtime = await this.getRuntime();
    // Free the agent-side session too (capability-gated, best-effort): the
    // local rows are going away, so the agent should drop its state as well.
    // This must run before cancelGeneration, which unbinds and kills the
    // process; stop the active turn non-destructively first.
    await this.interruptActiveTurn(sessionId).catch(() => undefined);
    try {
      const handle = runtime.processManager.getBoundProcess(sessionId);
      const agentId = handle?.agentId;
      const bound = agentId ? await runtime.sessionPersistence.getSessionData(sessionId, agentId) : null;
      if (handle && agentId && bound?.sessionId && handle.capabilitySnapshot?.supports.sessionDelete) {
        await handle.connection.agent.request(acpMethods.agent.session.delete, {
          sessionId: bound.sessionId,
        });
      }
    } catch (error) {
      console.warn(`[ACP] session/delete failed during purge of ${sessionId}:`, error);
    }
    await this.cancelGeneration(sessionId).catch(() => undefined);
    this.forgetSessionCursors(runtime, sessionId);
    await runtime.sessionPersistence.deleteAllSessions(sessionId);
  }

  async respondToolInteraction(
    sessionId: string,
    _messageId: string,
    toolCallId: string,
    response: ToolInteractionResponse,
  ): Promise<ToolInteractionResult> {
    if (response.kind === "elicitation") {
      const pendingElicitation = this.pendingElicitations.get(toolCallId);
      if (!pendingElicitation || pendingElicitation.sessionId !== sessionId) {
        // Stale overlay: the session was interrupted/closed before the user
        // responded. Clear it gracefully so the renderer can drop the block.
        console.warn(`[acp] respondToolInteraction: no pending elicitation for ${toolCallId} (session ${sessionId})`);
        return { handledInline: true };
      }
      this.pendingElicitations.delete(toolCallId);
      if (response.action === "accept") {
        pendingElicitation.resolve({ action: "accept", content: response.content ?? null });
      } else {
        pendingElicitation.resolve({ action: response.action });
      }
      return { handledInline: true };
    }

    const pending = this.pendingPermissions.get(toolCallId);
    if (!pending || pending.sessionId !== sessionId) {
      // Stale overlay: the session was interrupted/closed before the user
      // responded. Clear it gracefully instead of throwing so the renderer can
      // drop the overlay without surfacing an error.
      console.warn(`[acp] respondToolInteraction: no pending permission for ${toolCallId} (session ${sessionId})`);
      return { handledInline: true };
    }
    if (response.kind !== "permission") {
      throw new Error("ACP permission requests only accept permission responses.");
    }

    this.pendingPermissions.delete(toolCallId);
    pending.resolve(this.pickPermissionResponse(pending.options, response.granted));
    return { handledInline: true };
  }

  async testConnection(providerId: string, modelId?: string): Promise<{ isOk: boolean; errorMsg: string | null }> {
    if (providerId !== ACP_PROVIDER_ID) {
      return { isOk: false, errorMsg: "Not an ACP provider" };
    }
    try {
      const agents = (await this.configPresenter.getAcpAgents()) as Array<{ id: string }>;
      if (modelId && !agents.some((agent) => agent.id === modelId)) {
        return { isOk: false, errorMsg: `ACP agent not found: ${modelId}` };
      }
      return { isOk: true, errorMsg: null };
    } catch (error) {
      return { isOk: false, errorMsg: error instanceof Error ? error.message : String(error) };
    }
  }
}
