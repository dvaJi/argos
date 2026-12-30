import { unsafeCoerce } from "@argos/shared/lib/coerce";
import type {
  Agent,
  AgentTapeAnchorResult,
  AgentTapeAnchorsOptions,
  AgentTapeInfo,
  AgentTapeSearchOptions,
  AgentTapeSearchResult,
  AgentTransferBlockReason,
  AgentTransferImpact,
  AgentTransferImpactSample,
  ChatMessagePageResult,
  SessionListItem,
  SessionLightweightListResult,
  SessionPageCursor,
  IAgentImplementation,
  CreateSessionInput,
  CreateDetachedSessionInput,
  SessionRecord,
  SessionWithState,
  ChatMessageRecord,
  MessagePageCursor,
  MessageTraceRecord,
  MessageStartResult,
  MessageFile,
  SendMessageInput,
  UserMessageContent,
  AssistantMessageBlock,
  PermissionMode,
  SessionCompactionState,
  SessionGenerationSettings,
  ArgosSubagentMeta,
  ToolInteractionResponse,
  ToolInteractionResult,
  PendingSessionInputRecord,
} from "@argos/shared/types/agent-interface";
import type { ArgosTapeViewManifestRecord } from "@argos/shared/types/tape-view-manifest";
import type { SearchResult } from "@argos/shared/types/core/search";
import type {
  AcpConfigState,
  IConfigPresenter,
  HistorySearchHit,
  HistorySearchOptions,
  ILlmProviderPresenter,
  ISkillPresenter,
} from "@argos/shared/presenter";
import { AgentRegistry } from "@argos/backend-core";
import { NewSessionManager } from "./sessionManager";
import { NewMessageManager } from "./messageManager";
import { eventBus, SendTarget } from "#/eventbus";
import { SESSION_EVENTS } from "#/events";
import { publishArgosEvent } from "#/routes/publishArgosEvent";
import { resolveAcpAgentAlias } from "@argos/backend-core";
import type {
  AcpDaemonPort,
  ConversationExportFormat,
  DaemonSessionActionPort,
  DaemonSessionQueryPort,
  SessionPermissionPort,
  SessionUiPort,
} from "../runtimePorts";
import { hasAcpConfigStateData } from "@argos/acp-runtime";

type AgentTransferTargetContext = {
  agentId: string;
  agentType: "argos";
  providerId: string;
  modelId: string;
  projectDir: string | null;
  permissionMode: PermissionMode;
  generationSettings?: Partial<SessionGenerationSettings>;
  disabledAgentTools: Array<string>;
  subagentEnabled: boolean;
};

const SUBAGENT_SESSION_INIT_MAX_ATTEMPTS = 2;

const RETIRED_DEFAULT_AGENT_TOOLS = new Set(["find", "grep", "ls"]);
const LEGACY_AGENT_TOOL_NAME_MAP: Record<string, string> = {
  yo_browser_cdp_send: "cdp_send",
  yo_browser_window_open: "load_url",
  yo_browser_window_list: "get_browser_status",
};

type LegacySessionRuntimePort = SessionUiPort &
  Pick<SessionPermissionPort, "clearSessionPermissions" | "approvePermission">;

export class AgentSessionPresenter {
  private agentRegistry: AgentRegistry;
  private sessionManager: NewSessionManager;
  private messageManager: NewMessageManager;
  private llmProviderPresenter: ILlmProviderPresenter;
  private configPresenter: IConfigPresenter;
  private skillPresenter?: Pick<ISkillPresenter, "setActiveSkills" | "clearNewAgentSessionSkills">;
  private sessionPermissionPort?: SessionPermissionPort;
  private sessionUiPort?: SessionUiPort;
  private daemonSessionActionPort?: DaemonSessionActionPort;
  private daemonSessionQueryPort?: DaemonSessionQueryPort;
  private acpDaemonPort?: AcpDaemonPort;
  private readonly sessionStatusSnapshots = new Map<string, SessionWithState["status"]>();

  constructor(
    agentRuntimeAgent: IAgentImplementation,
    llmProviderPresenter: ILlmProviderPresenter,
    configPresenter: IConfigPresenter,
    skillPresenter?: Pick<ISkillPresenter, "setActiveSkills" | "clearNewAgentSessionSkills">,
    sessionRuntimePort?: LegacySessionRuntimePort,
    runtimePorts?: {
      sessionPermissionPort?: SessionPermissionPort;
      sessionUiPort?: SessionUiPort;
      daemonSessionActionPort?: DaemonSessionActionPort;
      daemonSessionQueryPort?: DaemonSessionQueryPort;
      acpDaemonPort?: AcpDaemonPort;
    },
  ) {
    this.llmProviderPresenter = llmProviderPresenter;
    this.configPresenter = configPresenter;
    this.skillPresenter = skillPresenter;
    this.agentRegistry = new AgentRegistry();
    this.sessionManager = new NewSessionManager();
    this.messageManager = new NewMessageManager(this.agentRegistry);
    this.sessionPermissionPort = runtimePorts?.sessionPermissionPort ?? sessionRuntimePort;
    this.sessionUiPort = runtimePorts?.sessionUiPort ?? sessionRuntimePort;
    this.daemonSessionActionPort = runtimePorts?.daemonSessionActionPort;
    this.daemonSessionQueryPort = runtimePorts?.daemonSessionQueryPort;
    this.acpDaemonPort = runtimePorts?.acpDaemonPort;

    // Register the built-in argos agent
    this.agentRegistry.register({ id: "argos", name: "Argos", type: "argos", enabled: true }, agentRuntimeAgent);

    eventBus.on(
      SESSION_EVENTS.STATUS_CHANGED,
      (payload: { sessionId?: string; status?: SessionWithState["status"] }) => {
        if (!payload?.sessionId || !payload?.status) {
          return;
        }

        this.sessionStatusSnapshots.set(payload.sessionId, payload.status);
      },
    );
  }

  // ---- IPC-facing methods ----

  async createSession(input: CreateSessionInput, webContentsId: number): Promise<SessionWithState> {
    const agentId = input.agentId || "argos";
    console.log(`[AgentSessionPresenter] createSession agent=${agentId} webContentsId=${webContentsId}`);
    const normalizedInput = this.normalizeCreateSessionInput(input);
    const agentType = await this.getAgentType(agentId);
    const argosAgentConfig = agentType === "argos" ? await this.resolveArgosAgentConfigCompat(agentId) : null;
    const projectDir =
      input.projectDir?.trim() ||
      argosAgentConfig?.defaultProjectPath?.trim() ||
      this.getDefaultProjectPathCompat() ||
      null;
    const disabledAgentTools =
      agentType === "argos"
        ? this.normalizeDisabledAgentTools(input.disabledAgentTools ?? argosAgentConfig?.disabledAgentTools)
        : [];
    const subagentEnabled = this.resolveSessionSubagentEnabled(
      agentType,
      input.subagentEnabled,
      argosAgentConfig?.subagentEnabled,
    );

    const agent = await this.resolveAgentImplementation(agentId);

    // Resolve provider/model
    const defaultModel = this.configPresenter.getDefaultModel();
    const providerId =
      input.providerId ?? argosAgentConfig?.defaultModelPreset?.providerId ?? defaultModel?.providerId ?? "";
    const modelId = input.modelId ?? argosAgentConfig?.defaultModelPreset?.modelId ?? defaultModel?.modelId ?? "";
    const permissionMode: PermissionMode =
      input.permissionMode !== undefined
        ? input.permissionMode === "default"
          ? "default"
          : "full_access"
        : argosAgentConfig?.permissionMode === "default"
          ? "default"
          : "full_access";
    const generationSettings = this.mergeArgosDefaultGenerationSettings(argosAgentConfig, input.generationSettings);
    console.log(`[AgentSessionPresenter] resolved provider=${providerId} model=${modelId}`);

    if (!providerId || !modelId) {
      throw new Error("No provider or model configured. Please set a default model in settings.");
    }
    this.assertAcpSessionHasWorkdir(providerId, projectDir);

    // Create session record
    const title = normalizedInput.text.slice(0, 50) || "New Chat";
    const sessionId = this.sessionManager.create(agentId, title, projectDir, {
      isDraft: false,
      disabledAgentTools,
      subagentEnabled,
    });
    console.log(`[AgentSessionPresenter] session created id=${sessionId} title="${title}"`);

    // Initialize agent-side session
    const initConfig: {
      agentId?: string;
      providerId: string;
      modelId: string;
      projectDir: string | null;
      permissionMode: PermissionMode;
      generationSettings?: Partial<SessionGenerationSettings>;
    } = {
      agentId,
      providerId,
      modelId,
      projectDir,
      permissionMode,
    };
    if (generationSettings) {
      initConfig.generationSettings = generationSettings;
    }
    try {
      await this.initializeSessionRuntime(agent, sessionId, initConfig);
    } catch (error) {
      await this.cleanupFailedSessionInitialization(agent, sessionId, providerId);
      throw error;
    }
    console.log(`[AgentSessionPresenter] agent.initSession done`);

    // Bind to window and emit activated
    this.sessionManager.bindWindow(webContentsId, sessionId);
    eventBus.sendToRenderer(SESSION_EVENTS.ACTIVATED, SendTarget.ALL_WINDOWS, {
      webContentsId,
      sessionId,
    });
    this.emitSessionListUpdated({
      sessionIds: [sessionId],
      reason: "created",
      activeSessionId: sessionId,
      webContentsId,
    });

    if (input.activeSkills && input.activeSkills.length > 0 && this.skillPresenter) {
      await this.skillPresenter.setActiveSkills(sessionId, input.activeSkills);
    }

    // Return enriched session first
    const state = await agent.getSessionState(sessionId);
    const sessionResult: SessionWithState = {
      id: sessionId,
      agentId,
      title,
      projectDir,
      isPinned: false,
      isDraft: false,
      sessionKind: "regular",
      parentSessionId: null,
      subagentEnabled,
      subagentMeta: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      status: state?.status ?? "idle",
      providerId: state?.providerId ?? providerId,
      modelId: state?.modelId ?? modelId,
    };

    // Start the first message (non-blocking) after returning session ID.
    if (normalizedInput.text.trim() || (normalizedInput.files?.length ?? 0) > 0) {
      console.log(`[AgentSessionPresenter] firing queuePendingInput (non-blocking)`);
      if (agent.queuePendingInput) {
        agent
          .queuePendingInput(sessionId, normalizedInput, {
            source: "send",
            projectDir,
          })
          .catch((error) => {
            console.error("[AgentSessionPresenter] queuePendingInput failed:", error);
          });
      } else {
        agent.processMessage(sessionId, normalizedInput, { projectDir }).catch((error) => {
          console.error("[AgentSessionPresenter] processMessage failed:", error);
        });
      }
    }
    void this.generateSessionTitle(sessionId, title, providerId, modelId);

    return sessionResult;
  }

  async createDetachedSession(input: CreateDetachedSessionInput): Promise<SessionWithState> {
    const agentId = input.agentId?.trim() || "argos";
    const title = input.title?.trim() || "New Chat";
    const agentType = await this.getAgentType(agentId);
    const argosAgentConfig = agentType === "argos" ? await this.resolveArgosAgentConfigCompat(agentId) : null;
    const projectDir =
      input.projectDir?.trim() ||
      argosAgentConfig?.defaultProjectPath?.trim() ||
      this.getDefaultProjectPathCompat() ||
      null;
    const disabledAgentTools =
      agentType === "argos"
        ? this.normalizeDisabledAgentTools(input.disabledAgentTools ?? argosAgentConfig?.disabledAgentTools)
        : [];
    const subagentEnabled = this.resolveSessionSubagentEnabled(
      agentType,
      input.subagentEnabled,
      argosAgentConfig?.subagentEnabled,
    );
    const agent = await this.resolveAgentImplementation(agentId);

    const defaultModel = this.configPresenter.getDefaultModel();
    const providerId =
      input.providerId ?? argosAgentConfig?.defaultModelPreset?.providerId ?? defaultModel?.providerId ?? "";
    const modelId = input.modelId ?? argosAgentConfig?.defaultModelPreset?.modelId ?? defaultModel?.modelId ?? "";
    const permissionMode: PermissionMode =
      input.permissionMode !== undefined
        ? input.permissionMode === "default"
          ? "default"
          : "full_access"
        : argosAgentConfig?.permissionMode === "default"
          ? "default"
          : "full_access";
    const generationSettings = this.mergeArgosDefaultGenerationSettings(argosAgentConfig, input.generationSettings);

    if (!providerId || !modelId) {
      throw new Error("No provider or model configured. Please set a default model in settings.");
    }
    this.assertAcpSessionHasWorkdir(providerId, projectDir);

    const sessionId = this.sessionManager.create(agentId, title, projectDir, {
      isDraft: false,
      disabledAgentTools,
      subagentEnabled,
    });

    try {
      await this.initializeSessionRuntime(agent, sessionId, {
        agentId,
        providerId,
        modelId,
        projectDir,
        permissionMode,
        generationSettings,
      });
    } catch (error) {
      await this.cleanupFailedSessionInitialization(agent, sessionId, providerId);
      throw error;
    }

    if (input.activeSkills && input.activeSkills.length > 0 && this.skillPresenter) {
      await this.skillPresenter.setActiveSkills(sessionId, input.activeSkills);
    }

    this.emitSessionListUpdated({
      sessionIds: [sessionId],
      reason: "created",
    });

    const state = await agent.getSessionState(sessionId);
    return {
      id: sessionId,
      agentId,
      title,
      projectDir,
      isPinned: false,
      isDraft: false,
      sessionKind: "regular",
      parentSessionId: null,
      subagentEnabled,
      subagentMeta: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      status: state?.status ?? "idle",
      providerId: state?.providerId ?? providerId,
      modelId: state?.modelId ?? modelId,
    };
  }

  async createSubagentSession(input: {
    parentSessionId: string;
    agentId: string;
    slotId: string;
    displayName: string;
    targetAgentId?: string | null;
    projectDir?: string | null;
    providerId: string;
    modelId: string;
    permissionMode: PermissionMode;
    generationSettings?: Partial<SessionGenerationSettings>;
    disabledAgentTools?: Array<string>;
    activeSkills?: Array<string>;
  }): Promise<SessionWithState> {
    const parentSessionId = input.parentSessionId?.trim();
    if (!parentSessionId) {
      throw new Error("Subagent session requires a parentSessionId.");
    }

    const slotId = input.slotId?.trim();
    if (!slotId) {
      throw new Error("Subagent session requires a slotId.");
    }

    const displayName = input.displayName?.trim() || "Subagent";
    const agentId = input.agentId?.trim();
    if (!agentId) {
      throw new Error("Subagent session requires an agentId.");
    }

    const runtimeConfig = await this.resolveSubagentSessionRuntimeConfig(input);
    const projectDir = input.projectDir?.trim() || null;
    const subagentMeta: ArgosSubagentMeta = {
      slotId,
      displayName,
      targetAgentId: runtimeConfig.targetAgentId || null,
    };
    this.assertAcpSessionHasWorkdir(runtimeConfig.providerId, projectDir);

    const agent = await this.resolveAgentImplementation(runtimeConfig.agentId);
    let lastError: unknown = null;

    for (let attempt = 1; attempt <= SUBAGENT_SESSION_INIT_MAX_ATTEMPTS; attempt += 1) {
      const sessionId = this.sessionManager.create(runtimeConfig.agentId, displayName, projectDir, {
        isDraft: false,
        disabledAgentTools: runtimeConfig.disabledAgentTools,
        subagentEnabled: false,
        sessionKind: "subagent",
        parentSessionId,
        subagentMeta,
      });

      try {
        await this.initializeSessionRuntime(agent, sessionId, {
          agentId: runtimeConfig.agentId,
          providerId: runtimeConfig.providerId,
          modelId: runtimeConfig.modelId,
          projectDir,
          permissionMode: input.permissionMode,
          generationSettings: runtimeConfig.generationSettings,
        });

        if (runtimeConfig.activeSkills.length > 0 && this.skillPresenter) {
          await this.skillPresenter.setActiveSkills(sessionId, runtimeConfig.activeSkills);
        }

        const record = this.sessionManager.get(sessionId);
        if (!record) {
          throw new Error(`Subagent session not found after creation: ${sessionId}`);
        }

        const session = (await this.buildSessionWithState(record)) as SessionWithState;
        this.emitSessionListUpdated({
          sessionIds: [session.id],
          reason: "created",
        });
        return session;
      } catch (error) {
        lastError = error;
        await this.cleanupFailedSessionInitialization(agent, sessionId, runtimeConfig.providerId);

        if (attempt >= SUBAGENT_SESSION_INIT_MAX_ATTEMPTS) {
          throw error;
        }

        console.warn(
          `[AgentSessionPresenter] Retrying subagent session initialization (${attempt}/${SUBAGENT_SESSION_INIT_MAX_ATTEMPTS - 1} retry used) for agent=${runtimeConfig.agentId} slot=${slotId}:`,
          error,
        );
      }
    }

    throw lastError instanceof Error ? lastError : new Error(`Failed to create subagent session for slot ${slotId}.`);
  }

  async ensureAcpDraftSession(input: {
    agentId: string;
    projectDir: string;
    permissionMode?: PermissionMode;
  }): Promise<SessionWithState> {
    const agentId = input.agentId?.trim();
    if (!agentId) {
      throw new Error("ACP draft session requires an agentId.");
    }

    const projectDir = input.projectDir?.trim();
    if (!projectDir) {
      throw new Error("ACP draft session requires a non-empty projectDir.");
    }

    await this.assertAcpAgent(agentId);
    const agent = await this.resolveAgentImplementation(agentId);
    const permissionMode: PermissionMode = input.permissionMode === "default" ? "default" : "full_access";

    let record = await this.findReusableDraftSession(agentId, projectDir, agent);
    let createdDraftSession = false;
    if (!record) {
      const sessionId = this.sessionManager.create(agentId, "New Chat", projectDir, {
        isDraft: true,
        subagentEnabled: false,
      });
      try {
        await this.ensureSessionRuntimeInitialized(agent, sessionId, {
          agentId,
          providerId: "acp",
          modelId: agentId,
          projectDir,
          permissionMode,
        });
      } catch (error) {
        await this.cleanupFailedSessionInitialization(agent, sessionId, "acp");
        throw error;
      }
      record = this.sessionManager.get(sessionId);
      if (!record) {
        throw new Error(`Failed to read created ACP draft session: ${sessionId}`);
      }
      createdDraftSession = true;
    } else {
      await this.ensureSessionRuntimeInitialized(agent, record.id, {
        agentId,
        providerId: "acp",
        modelId: agentId,
        projectDir,
        permissionMode,
      });
    }

    await this.acpDaemonPort?.prepareAcpSession(record.id, agentId, projectDir);
    this.emitSessionListUpdated({
      sessionIds: [record.id],
      reason: createdDraftSession ? "created" : "updated",
    });

    const state = await agent.getSessionState(record.id);
    return {
      ...record,
      status: state?.status ?? "idle",
      providerId: state?.providerId ?? "acp",
      modelId: state?.modelId ?? agentId,
    };
  }

  async sendMessage(sessionId: string, content: string | SendMessageInput): Promise<MessageStartResult> {
    let session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const wasDraft = session.isDraft;
    const normalizedInput = this.normalizeSendMessageInput(content);

    if (session.isDraft) {
      const title = normalizedInput.text.trim().slice(0, 50) || "New Chat";
      this.sessionManager.update(sessionId, { isDraft: false, title });
      this.emitSessionListUpdated({
        sessionIds: [sessionId],
        reason: "updated",
      });
      session = this.sessionManager.get(sessionId);
      if (!session) {
        throw new Error(`Session not found: ${sessionId}`);
      }
    }

    const agent = await this.resolveAgentImplementation(session.agentId);
    const state = await agent.getSessionState(sessionId);
    const hadMessages = (await agent.getMessages(sessionId)).length > 0;
    let providerId = state?.providerId ?? "";
    if (!providerId) {
      if ((await this.getAgentType(session.agentId)) === "acp") {
        providerId = "acp";
      }
    }
    this.assertAcpSessionHasWorkdir(providerId, session.projectDir ?? null);
    await this.syncAcpSessionWorkdir(providerId, sessionId, session.agentId, session.projectDir ?? null);
    if (agent.queuePendingInput) {
      await agent.queuePendingInput(sessionId, normalizedInput, {
        source: "send",
        projectDir: session.projectDir ?? null,
      });
      if (!hadMessages && !wasDraft) {
        void this.generateSessionTitle(sessionId, session.title, providerId, state?.modelId ?? "");
      }
      return {
        requestId: null,
        messageId: null,
      };
    }

    const result = await agent.processMessage(sessionId, normalizedInput, {
      projectDir: session.projectDir ?? null,
    });
    if (!hadMessages && !wasDraft) {
      void this.generateSessionTitle(sessionId, session.title, providerId, state?.modelId ?? "");
    }
    return result;
  }

  async steerActiveTurn(sessionId: string, content: string | SendMessageInput): Promise<void> {
    let session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const normalizedInput = this.normalizeSendMessageInput(content);

    if (session.isDraft) {
      const title = normalizedInput.text.trim().slice(0, 50) || "New Chat";
      this.sessionManager.update(sessionId, { isDraft: false, title });
      this.emitSessionListUpdated({
        sessionIds: [sessionId],
        reason: "updated",
      });
      session = this.sessionManager.get(sessionId);
      if (!session) {
        throw new Error(`Session not found: ${sessionId}`);
      }
    }

    const agent = await this.resolveAgentImplementation(session.agentId);
    const state = await agent.getSessionState(sessionId);
    let providerId = state?.providerId ?? "";
    if (!providerId && (await this.getAgentType(session.agentId)) === "acp") {
      providerId = "acp";
    }
    this.assertAcpSessionHasWorkdir(providerId, session.projectDir ?? null);
    await this.syncAcpSessionWorkdir(providerId, sessionId, session.agentId, session.projectDir ?? null);

    if (agent.steerActiveTurn) {
      await agent.steerActiveTurn(sessionId, normalizedInput);
    }
  }

  async listPendingInputs(sessionId: string) {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      return [];
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.listPendingInputs) {
      return [];
    }
    return await agent.listPendingInputs(sessionId);
  }

  async queuePendingInput(sessionId: string, content: string | SendMessageInput) {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    let currentSession = session;
    const normalizedInput = this.normalizeSendMessageInput(content);
    if (currentSession.isDraft) {
      const title = normalizedInput.text.trim().slice(0, 50) || "New Chat";
      this.sessionManager.update(sessionId, { isDraft: false, title });
      this.emitSessionListUpdated({
        sessionIds: [sessionId],
        reason: "updated",
      });
      currentSession = this.sessionManager.get(sessionId) ?? currentSession;
    }

    const agent = await this.resolveAgentImplementation(currentSession.agentId);
    if (!agent.queuePendingInput) {
      throw new Error(`Agent ${currentSession.agentId} does not support pending inputs.`);
    }

    let providerId = (await agent.getSessionState(sessionId))?.providerId ?? "";
    if (!providerId) {
      if ((await this.getAgentType(currentSession.agentId)) === "acp") {
        providerId = "acp";
      }
    }
    this.assertAcpSessionHasWorkdir(providerId, currentSession.projectDir ?? null);
    await this.syncAcpSessionWorkdir(providerId, sessionId, currentSession.agentId, currentSession.projectDir ?? null);
    return await agent.queuePendingInput(sessionId, normalizedInput, {
      source: "queue",
      projectDir: currentSession.projectDir ?? null,
    });
  }

  async updateQueuedInput(sessionId: string, itemId: string, content: string | SendMessageInput) {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.updateQueuedInput) {
      throw new Error(`Agent ${session.agentId} does not support pending input edits.`);
    }
    return await agent.updateQueuedInput(sessionId, itemId, this.normalizeSendMessageInput(content));
  }

  async moveQueuedInput(sessionId: string, itemId: string, toIndex: number) {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.moveQueuedInput) {
      throw new Error(`Agent ${session.agentId} does not support pending input sorting.`);
    }
    return await agent.moveQueuedInput(sessionId, itemId, toIndex);
  }

  async convertPendingInputToSteer(sessionId: string, itemId: string) {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.convertPendingInputToSteer) {
      throw new Error(`Agent ${session.agentId} does not support steer conversion.`);
    }
    return await agent.convertPendingInputToSteer(sessionId, itemId);
  }

  async deletePendingInput(sessionId: string, itemId: string): Promise<void> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.deletePendingInput) {
      throw new Error(`Agent ${session.agentId} does not support pending input deletion.`);
    }
    await agent.deletePendingInput(sessionId, itemId);
  }

  async steerPendingInput(sessionId: string, itemId: string): Promise<PendingSessionInputRecord> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.steerPendingInput) {
      throw new Error(`Agent ${session.agentId} does not support pending input steering.`);
    }
    return agent.steerPendingInput(sessionId, itemId);
  }

  async retryMessage(sessionId: string, messageId: string): Promise<void> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.retryMessage) {
      throw new Error(`Agent ${session.agentId} does not support message retry.`);
    }
    await agent.retryMessage(sessionId, messageId);
  }

  async deleteMessage(sessionId: string, messageId: string): Promise<void> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.deleteMessage) {
      throw new Error(`Agent ${session.agentId} does not support message deletion.`);
    }
    await agent.deleteMessage(sessionId, messageId);
  }

  async editUserMessage(sessionId: string, messageId: string, text: string): Promise<ChatMessageRecord> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.editUserMessage) {
      throw new Error(`Agent ${session.agentId} does not support user message editing.`);
    }
    return await agent.editUserMessage(sessionId, messageId, text);
  }

  async forkSession(sourceSessionId: string, targetMessageId: string, newTitle?: string): Promise<SessionWithState> {
    const sourceSession = this.sessionManager.get(sourceSessionId);
    if (!sourceSession) {
      throw new Error(`Session not found: ${sourceSessionId}`);
    }

    const agent = await this.resolveAgentImplementation(sourceSession.agentId);
    if (!agent.forkSessionFromMessage) {
      throw new Error(`Agent ${sourceSession.agentId} does not support session fork.`);
    }

    const sourceState = await agent.getSessionState(sourceSessionId);
    if (!sourceState) {
      throw new Error(`Session state not found: ${sourceSessionId}`);
    }

    const generationSettings = agent.getGenerationSettings ? await agent.getGenerationSettings(sourceSessionId) : null;

    const title = this.buildForkTitle(sourceSession.title, newTitle);
    const targetSessionId = this.sessionManager.create(sourceSession.agentId, title, sourceSession.projectDir ?? null, {
      isDraft: false,
    });

    try {
      await this.initializeSessionRuntime(agent, targetSessionId, {
        agentId: sourceSession.agentId,
        providerId: sourceState.providerId,
        modelId: sourceState.modelId,
        projectDir: sourceSession.projectDir ?? null,
        permissionMode: sourceState.permissionMode,
        generationSettings: generationSettings ?? undefined,
      });
      await agent.forkSessionFromMessage(sourceSessionId, targetSessionId, targetMessageId);
    } catch (error) {
      try {
        await agent.destroySession(targetSessionId);
      } catch (cleanupError) {
        console.warn(
          `[AgentSessionPresenter] Failed to cleanup forked session runtime ${targetSessionId}:`,
          cleanupError,
        );
      }
      this.sessionManager.delete(targetSessionId);
      throw error;
    }

    this.emitSessionListUpdated({
      sessionIds: [targetSessionId],
      reason: "created",
    });

    const record = this.sessionManager.get(targetSessionId);
    if (!record) {
      throw new Error(`Forked session not found: ${targetSessionId}`);
    }

    const targetState = await agent.getSessionState(targetSessionId);
    return {
      ...record,
      status: targetState?.status ?? "idle",
      providerId: targetState?.providerId ?? sourceState.providerId,
      modelId: targetState?.modelId ?? sourceState.modelId,
    };
  }

  async getSessionList(filters?: {
    agentId?: string;
    projectDir?: string;
    includeSubagents?: boolean;
    parentSessionId?: string;
  }): Promise<Array<SessionWithState>> {
    const records = this.sessionManager.list(filters);
    const enriched: Array<SessionWithState> = [];

    for (const record of records) {
      const session = await this.tryBuildSessionWithState(record, "list");
      if (session) {
        enriched.push(session);
      }
    }

    return enriched;
  }

  async getLightweightSessionList(options?: {
    limit?: number;
    cursor?: SessionPageCursor | null;
    includeSubagents?: boolean;
    agentId?: string;
    prioritizeSessionId?: string;
  }): Promise<SessionLightweightListResult> {
    const page = this.sessionManager.listPage({
      limit: options?.limit,
      cursor: options?.cursor,
      agentId: options?.agentId,
      includeSubagents: options?.includeSubagents,
    });
    const items = page.records.map((record) => this.mapSessionRecordToListItem(record));

    const prioritizeSessionId = options?.prioritizeSessionId?.trim();
    if (prioritizeSessionId) {
      const prioritizedRecord = this.sessionManager.get(prioritizeSessionId);
      if (prioritizedRecord && this.matchesLightweightFilter(prioritizedRecord, options)) {
        items.unshift(this.mapSessionRecordToListItem(prioritizedRecord));
      }
    }

    const deduped = this.dedupeAndSortSessionListItems(items);
    return {
      items: deduped,
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
    };
  }

  async getLightweightSessionsByIds(sessionIds: Array<string>): Promise<Array<SessionListItem>> {
    const dedupedIds = Array.from(
      new Set(
        sessionIds.flatMap((sessionId) => {
          const trimmed = sessionId.trim();
          return trimmed ? [trimmed] : [];
        }),
      ),
    );
    return this.dedupeAndSortSessionListItems(
      this.sessionManager.getMany(dedupedIds).map((record) => this.mapSessionRecordToListItem(record)),
    );
  }

  async getSession(sessionId: string): Promise<SessionWithState | null> {
    const record = this.sessionManager.get(sessionId);
    if (!record) {
      return null;
    }
    return await this.tryBuildSessionWithState(record);
  }

  async getMessages(sessionId: string): Promise<Array<ChatMessageRecord>> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    return agent.getMessages(sessionId);
  }

  async listMessagesPage(
    sessionId: string,
    options?: {
      limit?: number;
      cursor?: MessagePageCursor | null;
    },
  ): Promise<ChatMessagePageResult> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const agent = await this.resolveAgentImplementation(session.agentId);
    if (agent.listMessagesPage) {
      return await agent.listMessagesPage(sessionId, options);
    }

    const messages = await agent.getMessages(sessionId);
    const limit = Math.min(Math.max(Math.floor(options?.limit ?? 100), 1), 500);
    const cursor = options?.cursor ?? null;
    const filtered = cursor
      ? messages.filter(
          (message) =>
            message.orderSeq < cursor.orderSeq || (message.orderSeq === cursor.orderSeq && message.id < cursor.id),
        )
      : messages;
    const pageMessages = filtered.slice(Math.max(filtered.length - limit, 0));
    const hasMore = filtered.length > pageMessages.length;
    const nextCursor =
      hasMore && pageMessages.length > 0
        ? {
            orderSeq: pageMessages[0].orderSeq,
            id: pageMessages[0].id,
          }
        : null;

    return {
      messages: pageMessages,
      nextCursor,
      hasMore,
    };
  }

  async searchHistory(query: string, options?: HistorySearchOptions): Promise<Array<HistorySearchHit>> {
    if (this.daemonSessionQueryPort) {
      return await this.daemonSessionQueryPort.searchHistory(query, options);
    }

    // Search history is daemon-owned (sessions.searchHistory); there is no local store.
    return [];
  }

  async getSessionCompactionState(sessionId: string): Promise<SessionCompactionState> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.getSessionCompactionState) {
      return {
        status: "idle",
        cursorOrderSeq: 1,
        summaryUpdatedAt: null,
      };
    }

    return await agent.getSessionCompactionState(sessionId);
  }

  async compactSession(sessionId: string): Promise<{ compacted: boolean; state: SessionCompactionState }> {
    if (this.daemonSessionActionPort) {
      return await this.daemonSessionActionPort.compactSession(sessionId);
    }

    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.compactSession) {
      throw new Error(`Agent ${session.agentId} does not support manual compaction.`);
    }

    const agentType = await this.getAgentType(session.agentId);
    const state = await agent.getSessionState(sessionId);
    const providerId = state?.providerId || (agentType === "acp" ? "acp" : "");
    if (agentType === "acp" || providerId === "acp") {
      throw new Error("Manual compaction is only available for Argos agent sessions.");
    }

    return await agent.compactSession(sessionId);
  }

  async getTapeInfo(sessionId: string): Promise<AgentTapeInfo> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.getTapeInfo) {
      throw new Error(`Agent ${session.agentId} does not support tape info.`);
    }

    return await agent.getTapeInfo(sessionId);
  }

  async searchTape(
    sessionId: string,
    query: string,
    options?: AgentTapeSearchOptions,
  ): Promise<Array<AgentTapeSearchResult>> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.searchTape) {
      throw new Error(`Agent ${session.agentId} does not support tape search.`);
    }

    return await agent.searchTape(sessionId, query, options);
  }

  async listTapeAnchors(sessionId: string, options?: AgentTapeAnchorsOptions): Promise<Array<AgentTapeAnchorResult>> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.listTapeAnchors) {
      throw new Error(`Agent ${session.agentId} does not support tape anchors.`);
    }

    return await agent.listTapeAnchors(sessionId, options);
  }

  async handoffTape(
    sessionId: string,
    name: string,
    state: Record<string, unknown> = {},
  ): Promise<AgentTapeAnchorResult> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.handoffTape) {
      throw new Error(`Agent ${session.agentId} does not support tape handoff.`);
    }

    return await agent.handoffTape(sessionId, name, state);
  }

  async mergeSubagentTape(
    parentSessionId: string,
    childSessionId: string,
    meta: Record<string, unknown> = {},
  ): Promise<void> {
    const parentSession = this.sessionManager.get(parentSessionId);
    if (!parentSession) {
      throw new Error(`Session not found: ${parentSessionId}`);
    }

    const childSession = this.sessionManager.get(childSessionId);
    if (!childSession) {
      throw new Error(`Session not found: ${childSessionId}`);
    }
    if (childSession.parentSessionId !== parentSessionId) {
      throw new Error(`Session ${childSessionId} is not a child of ${parentSessionId}.`);
    }

    const agent = await this.resolveAgentImplementation(parentSession.agentId);
    if (!agent.mergeSubagentTape) {
      throw new Error(`Agent ${parentSession.agentId} does not support subagent tape merge.`);
    }

    await agent.mergeSubagentTape(parentSessionId, childSessionId, meta);
  }

  async discardSubagentTape(
    parentSessionId: string,
    childSessionId: string,
    meta: Record<string, unknown> = {},
  ): Promise<void> {
    const parentSession = this.sessionManager.get(parentSessionId);
    if (!parentSession) {
      throw new Error(`Session not found: ${parentSessionId}`);
    }

    const childSession = this.sessionManager.get(childSessionId);
    if (!childSession) {
      throw new Error(`Session not found: ${childSessionId}`);
    }
    if (childSession.parentSessionId !== parentSessionId) {
      throw new Error(`Session ${childSessionId} is not a child of ${parentSessionId}.`);
    }

    const agent = await this.resolveAgentImplementation(parentSession.agentId);
    if (!agent.discardSubagentTape) {
      throw new Error(`Agent ${parentSession.agentId} does not support subagent tape discard.`);
    }

    await agent.discardSubagentTape(parentSessionId, childSessionId, meta);
  }

  async getSearchResults(messageId: string, searchId?: string): Promise<Array<SearchResult>> {
    if (this.daemonSessionQueryPort) {
      return await this.daemonSessionQueryPort.getSearchResults(messageId, searchId);
    }

    // Search results are daemon-owned (sessions.getSearchResults); there is no local store.
    return [];
  }

  async listMessageTraces(messageId: string): Promise<Array<MessageTraceRecord>> {
    if (this.daemonSessionQueryPort) {
      return await this.daemonSessionQueryPort.listMessageTraces(messageId);
    }

    return [];
  }

  async getViewManifests(sessionId: string): Promise<Array<ArgosTapeViewManifestRecord>> {
    if (this.daemonSessionQueryPort) {
      return await this.daemonSessionQueryPort.getViewManifests(sessionId);
    }

    return [];
  }

  async getViewLineage(sessionId: string): Promise<Array<ArgosTapeViewManifestRecord>> {
    if (this.daemonSessionQueryPort) {
      return await this.daemonSessionQueryPort.getViewLineage(sessionId);
    }

    return [];
  }

  async getMessageTraceCount(messageId: string): Promise<number> {
    const normalizedMessageId = messageId?.trim();
    if (!normalizedMessageId) {
      return 0;
    }
    return 0;
  }

  async getMessageIds(sessionId: string): Promise<Array<string>> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    return agent.getMessageIds(sessionId);
  }

  async getMessage(messageId: string): Promise<ChatMessageRecord | null> {
    return this.messageManager.getMessage(messageId);
  }

  async translateText(text: string, locale?: string, agentId?: string): Promise<string> {
    if (this.daemonSessionQueryPort) {
      return await this.daemonSessionQueryPort.translateText(text, locale, agentId);
    }

    const input = text?.trim();
    if (!input) {
      return "";
    }

    const defaultModel = this.configPresenter.getDefaultModel();
    const assistantSelection = await this.resolveAssistantModelSelection(
      agentId ?? "argos",
      defaultModel?.providerId || "",
      defaultModel?.modelId || "",
    );
    const providerId = assistantSelection.providerId;
    const modelId = assistantSelection.modelId;
    if (!providerId || !modelId) {
      throw new Error("No provider or model configured. Please set a default model in settings.");
    }

    const targetLanguage = this.resolveTranslateLanguage(locale);
    const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
      {
        role: "system",
        content: `You are a translation assistant. Translate the user input into ${targetLanguage}. Return only the translated text with no explanations.`,
      },
      {
        role: "user",
        content: input,
      },
    ];

    const translated = await this.llmProviderPresenter.generateCompletion(providerId, messages, modelId, 0.2, 1024);
    return translated.trim();
  }

  async activateSession(webContentsId: number, sessionId: string): Promise<void> {
    this.sessionManager.bindWindow(webContentsId, sessionId);
    eventBus.sendToRenderer(SESSION_EVENTS.ACTIVATED, SendTarget.ALL_WINDOWS, {
      webContentsId,
      sessionId,
    });
    publishArgosEvent("sessions.updated", {
      sessionIds: [sessionId],
      reason: "activated",
      activeSessionId: sessionId,
      webContentsId,
    });
  }

  async deactivateSession(webContentsId: number): Promise<void> {
    this.sessionManager.unbindWindow(webContentsId);
    eventBus.sendToRenderer(SESSION_EVENTS.DEACTIVATED, SendTarget.ALL_WINDOWS, {
      webContentsId,
    });
    publishArgosEvent("sessions.updated", {
      sessionIds: [],
      reason: "deactivated",
      activeSessionId: null,
      webContentsId,
    });
  }

  async getActiveSession(webContentsId: number): Promise<SessionWithState | null> {
    const sessionId = this.sessionManager.getActiveSessionId(webContentsId);
    if (!sessionId) {
      return null;
    }
    const session = await this.getSession(sessionId);
    if (!session) {
      this.sessionManager.unbindWindow(webContentsId);
    }
    return session;
  }

  getActiveSessionId(webContentsId: number): string | null {
    return this.sessionManager.getActiveSessionId(webContentsId);
  }

  async getAgents(): Promise<Array<Agent>> {
    const [agents, acpEnabled] = await Promise.all([
      this.configPresenter.listAgents(),
      this.configPresenter.getAcpEnabled(),
    ]);

    return agents.filter((agent) => agent.type === "argos" || acpEnabled);
  }

  async renameSession(sessionId: string, title: string): Promise<void> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const normalized = title.trim();
    if (!normalized) {
      throw new Error("Session title cannot be empty.");
    }

    this.sessionManager.update(sessionId, { title: normalized });
    this.emitSessionListUpdated({
      sessionIds: [sessionId],
      reason: "updated",
    });
  }

  async toggleSessionPinned(sessionId: string, pinned: boolean): Promise<void> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    this.sessionManager.update(sessionId, { isPinned: pinned });
    this.emitSessionListUpdated({
      sessionIds: [sessionId],
      reason: "updated",
    });
  }

  async clearSessionMessages(sessionId: string): Promise<void> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.clearMessages) {
      throw new Error(`Agent ${session.agentId} does not support clearing messages.`);
    }

    await agent.clearMessages(sessionId);
    this.emitSessionListUpdated({
      sessionIds: [sessionId],
      reason: "updated",
    });
  }

  async exportSession(
    sessionId: string,
    format: ConversationExportFormat,
  ): Promise<{ filename: string; content: string }> {
    if (this.daemonSessionActionPort) {
      return await this.daemonSessionActionPort.exportSession(sessionId, format);
    }

    // Session export is daemon-owned (sessions.export); there is no local exporter.
    throw new Error("Session export is only available when the daemon is connected.");
  }

  async deleteSession(sessionId: string): Promise<void> {
    const deletedSessionIds = await this.deleteSessionInternal(sessionId);
    this.emitSessionListUpdated({
      sessionIds: deletedSessionIds,
      reason: "deleted",
    });
  }

  async getAgentTransferImpact(agentId: string): Promise<AgentTransferImpact> {
    if (this.daemonSessionActionPort) {
      return await this.daemonSessionActionPort.getAgentTransferImpact(agentId);
    }

    const normalizedAgentId = agentId.trim();
    if (!normalizedAgentId) {
      throw new Error("Agent id is required.");
    }

    const sessions = this.sessionManager.list({
      agentId: normalizedAgentId,
      includeSubagents: true,
    });
    const samples: Array<AgentTransferImpactSample> = [];
    let emptyDrafts = 0;
    let movableSessions = 0;
    let blockedSessions = 0;

    for (const session of sessions) {
      const assessment = await this.assessTransferSession(session);
      if (assessment.isEmptyDraft) {
        emptyDrafts += 1;
      }
      if (assessment.blockReason) {
        blockedSessions += 1;
      } else if (!assessment.isEmptyDraft) {
        movableSessions += 1;
      }

      if (samples.length < 6 && (!assessment.isEmptyDraft || assessment.blockReason)) {
        samples.push({
          id: session.id,
          title: session.title,
          sessionKind: session.sessionKind,
          isDraft: Boolean(session.isDraft),
          projectDir: session.projectDir,
          status: assessment.status,
          blockReason: assessment.blockReason,
        });
      }
    }

    return {
      agentId: normalizedAgentId,
      totalSessions: sessions.length,
      regularSessions: sessions.filter((session) => session.sessionKind === "regular").length,
      subagentSessions: sessions.filter((session) => session.sessionKind === "subagent").length,
      emptyDrafts,
      movableSessions,
      blockedSessions,
      samples,
    };
  }

  async moveAgentSessions(
    fromAgentId: string,
    toAgentId: string,
  ): Promise<{ movedSessionIds: Array<string>; deletedSessionIds: Array<string> }> {
    if (this.daemonSessionActionPort) {
      return await this.daemonSessionActionPort.moveAgentSessions(fromAgentId, toAgentId);
    }

    const sourceAgentId = fromAgentId.trim();
    const targetAgentId = toAgentId.trim();
    if (!sourceAgentId || !targetAgentId) {
      throw new Error("Source and target agent ids are required.");
    }
    if (sourceAgentId === targetAgentId) {
      throw new Error("Source and target agents cannot be the same.");
    }
    await this.resolveTransferTargetContext(targetAgentId, null);

    const sessions = this.sessionManager.list({
      agentId: sourceAgentId,
      includeSubagents: true,
    });
    const transferSessionIds: Array<string> = [];
    const emptyDraftSessionIds: Array<string> = [];
    const movedSessionIds: Array<string> = [];
    const deletedSessionIds: Array<string> = [];
    const deletedSessionIdSet = new Set<string>();

    for (const session of sessions) {
      const assessment = await this.assessTransferSession(session);
      if (assessment.blockReason) {
        throw new Error(`Session ${session.id} cannot be moved: ${assessment.blockReason}`);
      }
      if (assessment.isEmptyDraft) {
        emptyDraftSessionIds.push(session.id);
        continue;
      }

      await this.resolveTransferTargetContext(targetAgentId, session.projectDir);
      transferSessionIds.push(session.id);
    }

    try {
      for (const sessionId of transferSessionIds) {
        if (deletedSessionIdSet.has(sessionId)) {
          continue;
        }
        if (!this.sessionManager.get(sessionId)) {
          throw new Error(`Session ${sessionId} is no longer available.`);
        }
        await this.moveSessionToAgentInternal(sessionId, targetAgentId, true);
        movedSessionIds.push(sessionId);
      }

      for (const sessionId of emptyDraftSessionIds) {
        if (deletedSessionIdSet.has(sessionId)) {
          continue;
        }
        if (!this.sessionManager.get(sessionId)) {
          throw new Error(`Session ${sessionId} is no longer available.`);
        }
        const deleted = await this.deleteSessionInternal(sessionId);
        deleted.forEach(deletedSessionIdSet.add);
        deletedSessionIds.push(...deleted);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const partialCounts = [
        movedSessionIds.length > 0 ? `${movedSessionIds.length} moved` : "",
        deletedSessionIds.length > 0 ? `${deletedSessionIds.length} deleted` : "",
      ].filter(Boolean);

      if (partialCounts.length > 0) {
        if (movedSessionIds.length > 0) {
          this.emitSessionListUpdated({
            sessionIds: movedSessionIds,
            reason: "updated",
          });
        }
        if (deletedSessionIds.length > 0) {
          this.emitSessionListUpdated({
            sessionIds: deletedSessionIds,
            reason: "deleted",
          });
        }
        throw new Error(`${message} Partial transfer completed: ${partialCounts.join(", ")}.`);
      }
      throw error;
    }

    if (movedSessionIds.length > 0) {
      this.emitSessionListUpdated({
        sessionIds: movedSessionIds,
        reason: "updated",
      });
    }
    if (deletedSessionIds.length > 0) {
      this.emitSessionListUpdated({
        sessionIds: deletedSessionIds,
        reason: "deleted",
      });
    }

    return { movedSessionIds, deletedSessionIds };
  }

  async deleteAgentSessions(agentId: string): Promise<Array<string>> {
    if (this.daemonSessionActionPort) {
      return await this.daemonSessionActionPort.deleteAgentSessions(agentId);
    }

    const normalizedAgentId = agentId.trim();
    if (!normalizedAgentId) {
      throw new Error("Agent id is required.");
    }

    const sessions = this.sessionManager.list({
      agentId: normalizedAgentId,
      includeSubagents: true,
    });
    const deletedSessionIds: Array<string> = [];
    const deletedSessionIdSet = new Set<string>();

    for (const session of sessions) {
      const assessment = await this.assessTransferSession(session);
      if (assessment.blockReason) {
        throw new Error(`Session ${session.id} cannot be deleted: ${assessment.blockReason}`);
      }
    }

    for (const session of sessions) {
      if (deletedSessionIdSet.has(session.id) || !this.sessionManager.get(session.id)) {
        continue;
      }
      const deleted = await this.deleteSessionInternal(session.id);
      deleted.forEach(deletedSessionIdSet.add);
      deletedSessionIds.push(...deleted);
    }

    if (deletedSessionIds.length > 0) {
      this.emitSessionListUpdated({
        sessionIds: deletedSessionIds,
        reason: "deleted",
      });
    }

    return deletedSessionIds;
  }

  async moveSessionToAgent(sessionId: string, toAgentId: string): Promise<SessionWithState> {
    if (this.daemonSessionActionPort) {
      return await this.daemonSessionActionPort.moveSessionToAgent(sessionId, toAgentId);
    }

    const updated = await this.moveSessionToAgentInternal(sessionId, toAgentId);
    this.emitSessionListUpdated({
      sessionIds: [sessionId],
      reason: "updated",
    });
    return updated;
  }

  async cancelGeneration(sessionId: string): Promise<void> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      return;
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    await agent.cancelGeneration(sessionId);
  }

  clearSessionPermissions(sessionId: string): void {
    this.sessionPermissionPort?.clearSessionPermissions(sessionId);
  }

  async respondToolInteraction(
    sessionId: string,
    messageId: string,
    toolCallId: string,
    response: ToolInteractionResponse,
  ): Promise<ToolInteractionResult> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.respondToolInteraction) {
      throw new Error(`Agent ${session.agentId} does not support tool interaction response.`);
    }
    return await agent.respondToolInteraction(sessionId, messageId, toolCallId, response);
  }

  async getAcpSessionCommands(sessionId: string): Promise<
    Array<{
      name: string;
      description: string;
      input?: { hint: string } | null;
    }>
  > {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      return [];
    }
    if (!(await this.isAcpBackedSession(sessionId, session.agentId))) {
      return [];
    }
    return (await this.acpDaemonPort?.getAcpSessionCommands(sessionId)) ?? [];
  }

  async getAcpSessionConfigOptions(sessionId: string): Promise<AcpConfigState | null> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      return null;
    }
    if (!(await this.isAcpBackedSession(sessionId, session.agentId))) {
      return null;
    }

    let configState = (await this.acpDaemonPort?.getAcpSessionConfigOptions(sessionId)) ?? null;
    if (hasAcpConfigStateData(configState) || !session.projectDir?.trim()) {
      return configState;
    }

    const agent = await this.resolveAgentImplementation(session.agentId);
    const runtimeState = await agent.getSessionState(sessionId);
    const permissionMode: PermissionMode = runtimeState?.permissionMode === "default" ? "default" : "full_access";

    await this.ensureSessionRuntimeInitialized(agent, sessionId, {
      agentId: session.agentId,
      providerId: "acp",
      modelId: session.agentId,
      projectDir: session.projectDir,
      permissionMode,
    });
    await this.acpDaemonPort?.prepareAcpSession(sessionId, session.agentId, session.projectDir);

    configState = (await this.acpDaemonPort?.getAcpSessionConfigOptions(sessionId)) ?? null;
    return configState;
  }

  async setAcpSessionConfigOption(
    sessionId: string,
    configId: string,
    value: string | boolean,
  ): Promise<AcpConfigState | null> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    if (!(await this.isAcpBackedSession(sessionId, session.agentId))) {
      throw new Error("ACP session config options are only available for ACP sessions.");
    }
    return (await this.acpDaemonPort?.setAcpSessionConfigOption(sessionId, configId, value)) ?? null;
  }

  async getPermissionMode(sessionId: string): Promise<PermissionMode> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.getPermissionMode) {
      return "full_access";
    }
    return await agent.getPermissionMode(sessionId);
  }

  async setPermissionMode(sessionId: string, mode: PermissionMode): Promise<void> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.setPermissionMode) {
      return;
    }
    await agent.setPermissionMode(sessionId, mode);
  }

  async setSessionSubagentEnabled(sessionId: string, enabled: boolean): Promise<SessionWithState> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    if (session.sessionKind !== "regular") {
      throw new Error("Only regular sessions can change subagent state.");
    }

    if ((await this.getAgentType(session.agentId)) !== "argos") {
      throw new Error("Only Argos sessions can change subagent state.");
    }

    this.sessionManager.update(sessionId, { subagentEnabled: enabled });
    const updated = this.sessionManager.get(sessionId);
    if (!updated) {
      throw new Error(`Session not found after update: ${sessionId}`);
    }

    this.emitSessionListUpdated({
      sessionIds: [sessionId],
      reason: "updated",
    });
    const sessionWithState = await this.tryBuildSessionWithState(updated);
    if (!sessionWithState) {
      throw new Error(`Failed to build session state for sessionId: ${sessionId}`);
    }

    return sessionWithState;
  }

  async setSessionModel(sessionId: string, providerId: string, modelId: string): Promise<SessionWithState> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const nextProviderId = providerId?.trim();
    const nextModelId = modelId?.trim();
    if (!nextProviderId || !nextModelId) {
      throw new Error("setSessionModel requires providerId and modelId.");
    }

    if ((await this.getAgentType(session.agentId)) === "acp") {
      throw new Error("ACP session model is locked.");
    }

    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.setSessionModel) {
      throw new Error(`Agent ${session.agentId} does not support session model switching.`);
    }

    await agent.setSessionModel(sessionId, nextProviderId, nextModelId);
    const state = await agent.getSessionState(sessionId);
    const updated: SessionWithState = {
      ...session,
      status: state?.status ?? "idle",
      providerId: state?.providerId ?? nextProviderId,
      modelId: state?.modelId ?? nextModelId,
    };
    this.emitSessionListUpdated({
      sessionIds: [sessionId],
      reason: "updated",
    });
    return updated;
  }

  async setSessionProjectDir(sessionId: string, projectDir: string | null): Promise<SessionWithState> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const agent = await this.resolveAgentImplementation(session.agentId);
    const state = await agent.getSessionState(sessionId);
    const providerId = state?.providerId?.trim() || ((await this.getAgentType(session.agentId)) === "acp" ? "acp" : "");
    const normalizedProjectDir = projectDir?.trim() || null;
    this.assertAcpSessionHasWorkdir(providerId, normalizedProjectDir);

    this.sessionManager.update(sessionId, { projectDir: normalizedProjectDir });

    if (agent.setSessionProjectDir) {
      await agent.setSessionProjectDir(sessionId, normalizedProjectDir);
    }
    await this.syncAcpSessionWorkdir(providerId, sessionId, session.agentId, normalizedProjectDir);

    const updated = this.sessionManager.get(sessionId);
    if (!updated) {
      throw new Error(`Session not found after update: ${sessionId}`);
    }

    this.emitSessionListUpdated({
      sessionIds: [sessionId],
      reason: "updated",
    });
    const sessionWithState = await this.tryBuildSessionWithState(updated);
    if (!sessionWithState) {
      throw new Error(`Failed to build session state after project update: ${sessionId}`);
    }
    return sessionWithState;
  }

  async getSessionGenerationSettings(sessionId: string): Promise<SessionGenerationSettings | null> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.getGenerationSettings) {
      return null;
    }
    return await agent.getGenerationSettings(sessionId);
  }

  async getSessionDisabledAgentTools(sessionId: string): Promise<Array<string>> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    return this.sessionManager.getDisabledAgentTools(sessionId);
  }

  async updateSessionDisabledAgentTools(sessionId: string, disabledAgentTools: Array<string>): Promise<Array<string>> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const normalized = this.normalizeDisabledAgentTools(disabledAgentTools);
    this.sessionManager.updateDisabledAgentTools(sessionId, normalized);

    const agent = await this.resolveAgentImplementation(session.agentId);
    if (
      "invalidateSessionSystemPromptCache" in agent &&
      typeof agent.invalidateSessionSystemPromptCache === "function"
    ) {
      agent.invalidateSessionSystemPromptCache(sessionId);
    }

    return normalized;
  }

  async updateSessionGenerationSettings(
    sessionId: string,
    settings: Partial<SessionGenerationSettings>,
  ): Promise<SessionGenerationSettings> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const agent = await this.resolveAgentImplementation(session.agentId);
    if (!agent.updateGenerationSettings) {
      throw new Error(`Agent ${session.agentId} does not support generation settings updates.`);
    }
    return await agent.updateGenerationSettings(sessionId, settings);
  }

  private async generateSessionTitle(
    sessionId: string,
    initialTitle: string,
    fallbackProviderId: string,
    fallbackModelId: string,
  ): Promise<void> {
    try {
      const settled = await this.waitForSessionIdle(sessionId);
      if (!settled) {
        return;
      }

      const currentSession = this.sessionManager.get(sessionId);
      if (!currentSession) {
        return;
      }
      if (currentSession.title !== initialTitle) {
        return;
      }

      const agent = await this.resolveAgentImplementation(currentSession.agentId);
      const records = await agent.getMessages(sessionId);
      const titleMessages = this.buildTitleMessages(records);
      if (titleMessages.length === 0) {
        return;
      }

      const assistantSelection = await this.resolveAssistantModelSelection(
        currentSession.agentId,
        fallbackProviderId,
        fallbackModelId,
      );
      const preferredProviderId = assistantSelection.providerId;
      const preferredModelId = assistantSelection.modelId;

      let generatedTitle: string;
      try {
        generatedTitle = await this.generateTitleWithProvider(titleMessages, preferredProviderId, preferredModelId);
      } catch (error) {
        const shouldFallback = preferredProviderId !== fallbackProviderId || preferredModelId !== fallbackModelId;
        if (!shouldFallback) {
          throw error;
        }
        generatedTitle = await this.generateTitleWithProvider(titleMessages, fallbackProviderId, fallbackModelId);
      }

      const normalized = this.normalizeGeneratedTitle(generatedTitle);
      if (!normalized || normalized === initialTitle) {
        return;
      }

      const latest = this.sessionManager.get(sessionId);
      if (!latest) {
        return;
      }
      if (latest.title !== initialTitle) {
        return;
      }

      this.sessionManager.update(sessionId, { title: normalized });
      this.emitSessionListUpdated({
        sessionIds: [sessionId],
        reason: "updated",
      });
    } catch (error) {
      console.warn(`[AgentSessionPresenter] title generation skipped for session=${sessionId}:`, error);
    }
  }

  private emitSessionListUpdated(
    options: {
      sessionIds?: Array<string>;
      reason?: "created" | "updated" | "deleted" | "list-refreshed";
      activeSessionId?: string | null;
      webContentsId?: number;
    } = {},
  ): void {
    const sessionIds = Array.from(
      new Set(options.sessionIds?.map((sessionId) => sessionId.trim()).filter(Boolean) ?? []),
    );
    const reason = options.reason ?? (sessionIds.length > 0 ? "updated" : "list-refreshed");

    eventBus.sendToRenderer(SESSION_EVENTS.LIST_UPDATED, SendTarget.ALL_WINDOWS);
    publishArgosEvent("sessions.updated", {
      sessionIds,
      reason,
      activeSessionId: options.activeSessionId,
      webContentsId: options.webContentsId,
    });
    this.sessionUiPort?.refreshSessionUi();
  }

  private async waitForSessionIdle(sessionId: string): Promise<boolean> {
    const MAX_WAIT_MS = 30_000;
    const POLL_MS = 250;
    const startedAt = Date.now();
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    while (Date.now() - startedAt < MAX_WAIT_MS) {
      const session = this.sessionManager.get(sessionId);
      if (!session) {
        return false;
      }

      const agent = await this.resolveAgentImplementation(session.agentId);
      const state = await agent.getSessionState(sessionId);
      if (!state) {
        return false;
      }
      if (state.status === "idle" || state.status === "done" || state.status === "blocked") {
        return true;
      }
      if (state.status === "error") {
        return false;
      }

      await sleep(POLL_MS);
    }

    return false;
  }

  private async buildSessionWithState(
    record: SessionRecord,
    mode: "full" | "list" = "full",
  ): Promise<SessionWithState> {
    const agent = await this.resolveAgentImplementation(record.agentId);
    const state =
      mode === "list" && agent.getSessionListState
        ? await agent.getSessionListState(record.id)
        : await agent.getSessionState(record.id);
    const status = state?.status ?? "idle";
    this.sessionStatusSnapshots.set(record.id, status);
    return {
      ...record,
      status,
      providerId: state?.providerId ?? "",
      modelId: state?.modelId ?? "",
    };
  }

  private mapSessionRecordToListItem(record: SessionRecord): SessionListItem {
    return {
      ...record,
      status: this.sessionStatusSnapshots.get(record.id) ?? "idle",
    };
  }

  private dedupeAndSortSessionListItems(items: Array<SessionListItem>): Array<SessionListItem> {
    const sessionMap = new Map<string, SessionListItem>();
    for (const item of items) {
      sessionMap.set(item.id, item);
    }

    return Array.from(sessionMap.values()).sort((left, right) => {
      if (right.updatedAt !== left.updatedAt) {
        return right.updatedAt - left.updatedAt;
      }

      return right.id.localeCompare(left.id);
    });
  }

  private matchesLightweightFilter(
    record: SessionRecord,
    options?: {
      includeSubagents?: boolean;
      agentId?: string;
    },
  ): boolean {
    if (options?.agentId && record.agentId !== options.agentId) {
      return false;
    }

    if (options?.includeSubagents !== true && record.sessionKind === "subagent") {
      return false;
    }

    return true;
  }

  private async tryBuildSessionWithState(
    record: SessionRecord,
    mode: "full" | "list" = "full",
  ): Promise<SessionWithState> {
    try {
      return await this.buildSessionWithState(record, mode);
    } catch (error) {
      console.warn(
        `[AgentSessionPresenter] Skipping unavailable session id=${record.id} agent=${record.agentId}:`,
        error,
      );
      return unsafeCoerce<SessionWithState>(null);
    }
  }

  private async resolveAgentImplementation(agentId: string): Promise<IAgentImplementation> {
    const resolvedAgentId = resolveAcpAgentAlias(agentId);

    if (this.agentRegistry.has(resolvedAgentId)) {
      return this.agentRegistry.resolve(resolvedAgentId);
    }

    const agentType = await this.getAgentType(resolvedAgentId);
    if (agentType === "argos" || agentType === "acp") {
      return this.agentRegistry.resolve("argos");
    }

    throw new Error(`Agent not found: ${agentId}`);
  }

  private async assertAcpAgent(agentId: string): Promise<void> {
    const resolvedAgentId = resolveAcpAgentAlias(agentId);
    if ((await this.getAgentType(resolvedAgentId)) !== "acp") {
      throw new Error(`Agent ${agentId} is not an ACP agent.`);
    }
  }

  private async getAgentType(agentId: string): Promise<"argos" | "acp" | null> {
    if (typeof this.configPresenter.getAgentType !== "function") {
      const resolvedAgentId = resolveAcpAgentAlias(agentId);
      if (resolvedAgentId === "argos") {
        return "argos";
      }
      const fallbackAgent = await this.configPresenter.getAgent?.(resolvedAgentId);
      if (fallbackAgent?.type === "acp" || fallbackAgent?.type === "argos") {
        return fallbackAgent.type;
      }

      const acpAgents = await this.configPresenter.getAcpAgents?.();
      if (acpAgents?.some((agent) => resolveAcpAgentAlias(agent.id) === resolvedAgentId)) {
        return "acp";
      }

      return null;
    }

    return await this.configPresenter.getAgentType(resolveAcpAgentAlias(agentId));
  }

  private async resolveArgosAgentConfigCompat(
    agentId: string,
  ): Promise<Awaited<ReturnType<IConfigPresenter["resolveArgosAgentConfig"]>> | null> {
    if (typeof this.configPresenter.resolveArgosAgentConfig !== "function") {
      return {} as Awaited<ReturnType<IConfigPresenter["resolveArgosAgentConfig"]>>;
    }

    return await this.configPresenter.resolveArgosAgentConfig(agentId);
  }

  private getDefaultProjectPathCompat(): string | null {
    if (typeof this.configPresenter.getDefaultProjectPath !== "function") {
      return null;
    }

    return this.configPresenter.getDefaultProjectPath() ?? null;
  }

  private async resolveAssistantModelSelection(
    agentId: string,
    fallbackProviderId: string,
    fallbackModelId: string,
  ): Promise<{ providerId: string; modelId: string }> {
    if ((await this.getAgentType(agentId)) === "argos") {
      const config = await this.resolveArgosAgentConfigCompat(agentId);
      const providerId = config?.assistantModel?.providerId?.trim();
      const modelId = config?.assistantModel?.modelId?.trim();
      if (providerId && modelId) {
        return {
          providerId,
          modelId,
        };
      }
    }

    return {
      providerId: fallbackProviderId,
      modelId: fallbackModelId,
    };
  }

  private mergeArgosDefaultGenerationSettings(
    config: Awaited<ReturnType<IConfigPresenter["resolveArgosAgentConfig"]>> | null,
    overrides?: Partial<SessionGenerationSettings>,
  ): Partial<SessionGenerationSettings> | undefined {
    const defaults: Partial<SessionGenerationSettings> = {};

    if (typeof config?.systemPrompt === "string") {
      defaults.systemPrompt = config.systemPrompt;
    }

    const merged = {
      ...defaults,
      ...overrides,
    };

    return Object.keys(merged).length > 0 ? merged : undefined;
  }

  private resolveSessionSubagentEnabled(
    agentType: "argos" | "acp" | null,
    inputEnabled?: boolean,
    configEnabled?: boolean,
  ): boolean {
    if (agentType !== "argos") {
      return false;
    }

    if (typeof inputEnabled === "boolean") {
      return inputEnabled;
    }

    return configEnabled === true;
  }

  private async resolveSubagentSessionRuntimeConfig(input: {
    agentId: string;
    targetAgentId?: string | null;
    providerId: string;
    modelId: string;
    generationSettings?: Partial<SessionGenerationSettings>;
    disabledAgentTools?: Array<string>;
    activeSkills?: Array<string>;
  }): Promise<{
    agentId: string;
    targetAgentId: string | null;
    providerId: string;
    modelId: string;
    generationSettings?: Partial<SessionGenerationSettings>;
    disabledAgentTools: Array<string>;
    activeSkills: Array<string>;
  }> {
    const trimmedAgentId = input.agentId.trim();
    const resolvedAgentId = resolveAcpAgentAlias(trimmedAgentId);
    const normalizedTargetAgentId = input.targetAgentId?.trim() ? resolvedAgentId : null;
    const agentType = await this.getAgentType(resolvedAgentId);
    if (agentType !== "argos" && agentType !== "acp") {
      throw new Error(`Agent ${input.agentId} is not a valid subagent target.`);
    }

    if (agentType === "acp") {
      return {
        agentId: resolvedAgentId,
        targetAgentId: normalizedTargetAgentId,
        providerId: "acp",
        modelId: resolvedAgentId,
        generationSettings: {
          systemPrompt: "",
        },
        disabledAgentTools: [],
        activeSkills: [],
      };
    }

    return {
      agentId: resolvedAgentId,
      targetAgentId: normalizedTargetAgentId,
      providerId: input.providerId,
      modelId: input.modelId,
      generationSettings: input.generationSettings,
      disabledAgentTools: this.normalizeDisabledAgentTools(input.disabledAgentTools),
      activeSkills: this.normalizeActiveSkills(input.activeSkills),
    };
  }

  private async assessTransferSession(session: SessionRecord): Promise<{
    status: SessionWithState["status"];
    isEmptyDraft: boolean;
    blockReason?: AgentTransferBlockReason;
  }> {
    const agent = await this.resolveAgentImplementation(session.agentId);
    const state = await agent.getSessionState(session.id);
    const status = state?.status ?? "idle";
    const hasMessages = await this.hasSessionMessages(agent, session.id);
    const hasSubagentChildren =
      session.sessionKind === "regular" &&
      this.sessionManager.list({ includeSubagents: true, parentSessionId: session.id }).length > 0;
    const isEmptyDraft = Boolean(session.isDraft) && !hasMessages && !hasSubagentChildren;
    let hasPendingInput = false;

    if (agent.listPendingInputs) {
      try {
        hasPendingInput = (await agent.listPendingInputs(session.id)).length > 0;
      } catch (error) {
        console.warn(`[AgentSessionPresenter] Failed to inspect pending input for session=${session.id}:`, error);
        hasPendingInput = true;
      }
    }

    if (status === "generating" || status === "blocked") {
      return { status, isEmptyDraft, blockReason: "active" };
    }
    if (hasPendingInput) {
      return { status, isEmptyDraft, blockReason: "pending-input" };
    }

    return { status, isEmptyDraft };
  }

  private async moveSessionToAgentInternal(
    sessionId: string,
    toAgentId: string,
    allowSubagent: boolean = false,
  ): Promise<SessionWithState> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    if (!allowSubagent && session.sessionKind !== "regular") {
      throw new Error("Only regular conversations can be moved from the conversation menu.");
    }

    const targetAgentId = toAgentId.trim();
    if (!targetAgentId) {
      throw new Error("Target agent id is required.");
    }
    if (session.agentId === targetAgentId) {
      throw new Error("Conversation is already assigned to the selected agent.");
    }

    const assessment = await this.assessTransferSession(session);
    if (assessment.blockReason) {
      throw new Error(`Session ${sessionId} cannot be moved: ${assessment.blockReason}`);
    }

    const previousAgentId = session.agentId;
    const targetContext = await this.resolveTransferTargetContext(targetAgentId, session.projectDir);
    const previousAcpBacked = await this.isAcpBackedSession(sessionId, previousAgentId);
    const agent = await this.resolveAgentImplementation(targetContext.agentId);

    if (!agent.setSessionAgentContext) {
      throw new Error(`Agent ${targetContext.agentId} does not support session transfer.`);
    }

    await agent.setSessionAgentContext(sessionId, {
      agentId: targetContext.agentId,
      providerId: targetContext.providerId,
      modelId: targetContext.modelId,
      projectDir: targetContext.projectDir,
      permissionMode: targetContext.permissionMode,
      generationSettings: targetContext.generationSettings,
    });

    this.sessionManager.updateAgentId(sessionId, targetContext.agentId);
    this.sessionManager.update(sessionId, {
      projectDir: targetContext.projectDir,
      subagentEnabled: session.sessionKind === "regular" ? targetContext.subagentEnabled : false,
    });
    this.sessionManager.updateDisabledAgentTools(sessionId, targetContext.disabledAgentTools);

    await this.syncAcpSessionWorkdir(
      targetContext.providerId,
      sessionId,
      targetContext.agentId,
      targetContext.projectDir,
    );

    const updated = this.sessionManager.get(sessionId);
    if (!updated) {
      throw new Error(`Session not found after transfer: ${sessionId}`);
    }

    const sessionWithState = await this.tryBuildSessionWithState(updated);
    if (!sessionWithState) {
      throw new Error(`Failed to build session state after transfer: ${sessionId}`);
    }

    if (previousAcpBacked) {
      try {
        await this.acpDaemonPort?.clearAcpSession(sessionId);
      } catch (error) {
        console.warn(`[AgentSessionPresenter] Failed to clear stale ACP binding after transfer ${sessionId}:`, error);
      }
    }

    return sessionWithState;
  }

  private async resolveTransferTargetContext(
    targetAgentId: string,
    currentProjectDir: string | null,
  ): Promise<AgentTransferTargetContext> {
    const resolvedAgentId = resolveAcpAgentAlias(targetAgentId.trim());
    const agentType = await this.getAgentType(resolvedAgentId);
    if (agentType === "acp") {
      throw new Error("Conversation history cannot be moved to ACP agents.");
    }
    if (agentType !== "argos") {
      throw new Error(`Target agent not found: ${targetAgentId}`);
    }

    const currentProject = currentProjectDir?.trim() || null;
    const config = await this.resolveArgosAgentConfigCompat(resolvedAgentId);
    const defaultModel = this.configPresenter.getDefaultModel();
    const providerId = config?.defaultModelPreset?.providerId?.trim() || defaultModel?.providerId?.trim() || "";
    const modelId = config?.defaultModelPreset?.modelId?.trim() || defaultModel?.modelId?.trim() || "";
    if (!providerId || !modelId) {
      throw new Error("Target Argos agent does not have a default model.");
    }
    if (providerId.toLowerCase() === "acp") {
      throw new Error("Conversation history cannot be moved to ACP agents.");
    }

    return {
      agentId: resolvedAgentId,
      agentType,
      providerId,
      modelId,
      projectDir: currentProject || config?.defaultProjectPath?.trim() || this.getDefaultProjectPathCompat() || null,
      permissionMode: config?.permissionMode === "default" ? "default" : "full_access",
      generationSettings: this.mergeArgosDefaultGenerationSettings(config),
      disabledAgentTools: this.normalizeDisabledAgentTools(config?.disabledAgentTools),
      subagentEnabled: this.resolveSessionSubagentEnabled(agentType, undefined, config?.subagentEnabled),
    };
  }

  private async deleteSessionInternal(sessionId: string): Promise<Array<string>> {
    const session = this.sessionManager.get(sessionId);
    if (!session) {
      return [];
    }

    const deletedSessionIds: Array<string> = [];

    if (session.sessionKind === "regular") {
      const children = this.sessionManager.list({
        includeSubagents: true,
        parentSessionId: sessionId,
      });
      for (const child of children) {
        deletedSessionIds.push(...(await this.deleteSessionInternal(child.id)));
      }
    }

    const agent = await this.resolveAgentImplementation(session.agentId);
    const state = await agent.getSessionState(sessionId);
    let providerId = state?.providerId ?? "";
    if (!providerId && (await this.getAgentType(session.agentId)) === "acp") {
      providerId = "acp";
    }
    if (providerId === "acp") {
      await this.acpDaemonPort?.clearAcpSession(sessionId);
    }
    await agent.destroySession(sessionId);
    this.sessionPermissionPort?.clearSessionPermissions(sessionId);
    await this.skillPresenter?.clearNewAgentSessionSkills?.(sessionId);
    this.sessionManager.delete(sessionId);
    this.sessionStatusSnapshots.delete(sessionId);
    deletedSessionIds.push(sessionId);

    return deletedSessionIds;
  }

  private async isAcpBackedSession(sessionId: string, agentId: string): Promise<boolean> {
    const resolvedAgentId = resolveAcpAgentAlias(agentId);
    const agent = await this.resolveAgentImplementation(agentId);
    const state = await agent.getSessionState(sessionId);
    let providerId = state?.providerId ?? "";
    if (!providerId) {
      if ((await this.getAgentType(resolvedAgentId)) === "acp") {
        providerId = "acp";
      }
    }
    return providerId === "acp";
  }

  private async findReusableDraftSession(
    agentId: string,
    projectDir: string,
    agent: IAgentImplementation,
  ): Promise<SessionRecord | null> {
    const candidates = this.sessionManager.list({ agentId, projectDir });
    for (const session of candidates) {
      if (!session.isDraft) {
        continue;
      }
      const hasMessages = await this.hasSessionMessages(agent, session.id);
      if (!hasMessages) {
        return session;
      }
    }
    return null;
  }

  private async hasSessionMessages(agent: IAgentImplementation, sessionId: string): Promise<boolean> {
    try {
      const ids = await agent.getMessageIds(sessionId);
      return ids.length > 0;
    } catch (error) {
      console.warn(`[AgentSessionPresenter] Failed to inspect message ids for session=${sessionId}:`, error);
      return true;
    }
  }

  private async ensureSessionRuntimeInitialized(
    agent: IAgentImplementation,
    sessionId: string,
    config: {
      agentId?: string;
      providerId: string;
      modelId: string;
      projectDir: string;
      permissionMode: PermissionMode;
    },
  ): Promise<void> {
    const state = await agent.getSessionState(sessionId);
    if (!state) {
      await this.initializeSessionRuntime(agent, sessionId, config);
      return;
    }

    if (state.permissionMode && state.permissionMode !== config.permissionMode && agent.setPermissionMode) {
      await agent.setPermissionMode(sessionId, config.permissionMode);
    }

    await this.syncAcpSessionWorkdir(config.providerId, sessionId, config.agentId ?? config.modelId, config.projectDir);
  }

  private async initializeSessionRuntime(
    agent: IAgentImplementation,
    sessionId: string,
    config: {
      agentId?: string;
      providerId: string;
      modelId: string;
      projectDir?: string | null;
      permissionMode: PermissionMode;
      generationSettings?: Partial<SessionGenerationSettings>;
    },
  ): Promise<void> {
    await agent.initSession(sessionId, config);
    await this.syncAcpSessionWorkdir(
      config.providerId,
      sessionId,
      config.agentId ?? config.modelId,
      config.projectDir ?? null,
    );
  }

  private async syncAcpSessionWorkdir(
    providerId: string,
    conversationId: string,
    agentId: string,
    projectDir?: string | null,
  ): Promise<void> {
    if (providerId !== "acp") {
      return;
    }

    const normalizedProjectDir = projectDir?.trim();
    if (!normalizedProjectDir) {
      return;
    }

    try {
      await this.acpDaemonPort?.setAcpWorkdir(conversationId, resolveAcpAgentAlias(agentId), normalizedProjectDir);
    } catch (error) {
      console.warn("[AgentSessionPresenter] Failed to sync ACP workdir for session:", {
        conversationId,
        agentId,
        projectDir: normalizedProjectDir,
        error,
      });
      throw error;
    }
  }

  private async cleanupFailedSessionInitialization(
    agent: IAgentImplementation,
    sessionId: string,
    providerId?: string,
  ): Promise<void> {
    if (providerId === "acp") {
      try {
        await this.acpDaemonPort?.clearAcpSession(sessionId);
      } catch (error) {
        console.warn(
          `[AgentSessionPresenter] Failed to clear ACP session after initialization error ${sessionId}:`,
          error,
        );
      }
    }

    try {
      await agent.destroySession(sessionId);
    } catch (cleanupError) {
      console.warn(
        `[AgentSessionPresenter] Failed to cleanup session runtime after initialization error ${sessionId}:`,
        cleanupError,
      );
    }

    this.sessionManager.delete(sessionId);
  }

  private buildTitleMessages(
    records: Array<ChatMessageRecord>,
  ): Array<{ role: "system" | "user" | "assistant"; content: string }> {
    const sorted = [...records].sort((a, b) => a.orderSeq - b.orderSeq);
    const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [];

    for (const record of sorted) {
      if (record.role === "user") {
        const text = this.extractUserText(record.content);
        if (text) {
          messages.push({ role: "user", content: text });
        }
        continue;
      }

      if (record.role === "assistant") {
        const text = this.extractAssistantText(record.content);
        if (text) {
          messages.push({ role: "assistant", content: text });
        }
      }
    }

    return messages.slice(0, 6);
  }

  private extractUserText(content: string): string {
    try {
      const parsed = JSON.parse(content) as UserMessageContent | string;
      if (typeof parsed === "string") {
        return parsed.trim();
      }
      return typeof parsed.text === "string" ? parsed.text.trim() : "";
    } catch {
      return content.trim();
    }
  }

  private extractAssistantText(content: string): string {
    try {
      const parsed = JSON.parse(content) as Array<AssistantMessageBlock> | string;
      if (typeof parsed === "string") {
        return parsed.trim();
      }
      if (!Array.isArray(parsed)) {
        return "";
      }
      return parsed
        .filter((block) => block.type === "content")
        .map((block) => block.content)
        .join("\n")
        .trim();
    } catch {
      return content.trim();
    }
  }

  private normalizeGeneratedTitle(rawTitle: string): string {
    if (!rawTitle) {
      return "";
    }
    let cleaned = rawTitle.replaceAll(/<think>.*?<\/think>/gs, "").trim();
    cleaned = cleaned.replace(/^<think>/, "").trim();
    cleaned = cleaned.replaceAll(/^["'`]+|["'`]+$/g, "").trim();
    if (cleaned.length > 80) {
      cleaned = cleaned.slice(0, 80).trim();
    }
    return cleaned;
  }

  private async generateTitleWithProvider(
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    providerId: string,
    modelId: string,
  ): Promise<string> {
    if (this.daemonSessionQueryPort) {
      return await this.daemonSessionQueryPort.summaryTitles({
        messages,
        providerId,
        modelId,
        temperature: 0.3,
        maxTokens: 64,
      });
    }
    return await this.llmProviderPresenter.summaryTitles(messages, providerId, modelId);
  }

  private buildForkTitle(sourceTitle: string, customTitle?: string): string {
    const normalizedCustom = customTitle?.trim();
    if (normalizedCustom) {
      return normalizedCustom;
    }
    const base = sourceTitle?.trim() || "New Chat";
    if (base.length >= 60) {
      return base.slice(0, 60).trim();
    }
    return `${base} - Fork`;
  }

  private resolveTranslateLanguage(locale?: string): string {
    const normalized = locale?.trim().toLowerCase() || "";
    if (!normalized) {
      return "English";
    }
    if (normalized.startsWith("zh-cn") || normalized.startsWith("zh-hans")) {
      return "Simplified Chinese";
    }
    if (normalized.startsWith("zh-tw") || normalized.startsWith("zh-hk") || normalized.startsWith("zh-hant")) {
      return "Traditional Chinese";
    }
    if (normalized.startsWith("ja")) {
      return "Japanese";
    }
    if (normalized.startsWith("ko")) {
      return "Korean";
    }
    if (normalized.startsWith("fr")) {
      return "French";
    }
    if (normalized.startsWith("de")) {
      return "German";
    }
    if (normalized.startsWith("es")) {
      return "Spanish";
    }
    if (normalized.startsWith("pt")) {
      return "Portuguese";
    }
    if (normalized.startsWith("ru")) {
      return "Russian";
    }
    if (normalized.startsWith("it")) {
      return "Italian";
    }
    if (normalized.startsWith("tr")) {
      return "Turkish";
    }
    if (normalized.startsWith("pl")) {
      return "Polish";
    }
    if (normalized.startsWith("da")) {
      return "Danish";
    }
    if (normalized.startsWith("fa")) {
      return "Persian";
    }
    if (normalized.startsWith("he")) {
      return "Hebrew";
    }
    if (normalized.startsWith("en")) {
      return "English";
    }
    return "English";
  }

  private assertAcpSessionHasWorkdir(providerId: string, projectDir: string | null): void {
    if (providerId !== "acp") {
      return;
    }
    if (projectDir?.trim()) {
      return;
    }
    throw new Error("ACP agent requires selecting a workdir before sending messages.");
  }

  private normalizeSendMessageInput(content: string | SendMessageInput): SendMessageInput {
    if (typeof content === "string") {
      return { text: content, files: [] };
    }

    if (!content || typeof content !== "object") {
      return { text: "", files: [] };
    }

    const text = typeof content.text === "string" ? content.text : "";
    const files = Array.isArray(content.files)
      ? content.files.filter((file): file is MessageFile => Boolean(file))
      : [];
    return { text, files };
  }

  private normalizeCreateSessionInput(input: CreateSessionInput): SendMessageInput {
    const text = typeof input.message === "string" ? input.message : "";
    const files = Array.isArray(input.files) ? input.files.filter((file): file is MessageFile => Boolean(file)) : [];
    return { text, files };
  }

  private normalizeDisabledAgentTools(disabledAgentTools?: Array<string>): Array<string> {
    if (!Array.isArray(disabledAgentTools)) {
      return [];
    }

    return Array.from(
      new Set(
        disabledAgentTools.flatMap((item) => {
          if (typeof item !== "string") {
            return [];
          }
          const trimmed = item.trim();
          const mapped = LEGACY_AGENT_TOOL_NAME_MAP[trimmed] ?? trimmed;
          return mapped && !RETIRED_DEFAULT_AGENT_TOOLS.has(mapped) ? [mapped] : [];
        }),
      ),
    ).sort((left, right) => left.localeCompare(right));
  }

  private normalizeActiveSkills(activeSkills?: Array<string>): Array<string> {
    if (!Array.isArray(activeSkills)) {
      return [];
    }

    return Array.from(
      new Set(
        activeSkills.flatMap((item) => {
          if (typeof item !== "string") {
            return [];
          }
          const trimmed = item.trim();
          return trimmed ? [trimmed] : [];
        }),
      ),
    );
  }
}
