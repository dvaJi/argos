import type {
  ChatMessagePageResult,
  ChatMessageRecord,
  CreateSessionInput,
  MessagePageCursor,
  MessageStartResult,
  SendMessageInput,
  SessionWithState,
  ToolInteractionResponse,
  ToolInteractionResult,
} from "@argos/shared/types/agent-interface";
import type { ArgosEventName, ArgosEventPayload } from "@argos/shared-contracts/events";
import type { AcpAgentDiagnostics, AcpDebugRequest, AcpDebugRunResult } from "@argos/shared/presenter";

export type SessionListFilters = {
  agentId?: string;
  projectDir?: string;
  includeSubagents?: boolean;
  parentSessionId?: string;
  /** Archived-session visibility (docs/features/thread-archive). `list` defaults to `include`. */
  archived?: "include" | "exclude" | "only";
};

export interface SessionRepository {
  create(input: CreateSessionInput, webContentsId: number): Promise<SessionWithState>;
  get(sessionId: string): Promise<SessionWithState | null>;
  list(filters?: SessionListFilters): Promise<Array<SessionWithState>>;
  activate(webContentsId: number, sessionId: string): Promise<void>;
  deactivate(webContentsId: number): Promise<void>;
  getActive(webContentsId: number): Promise<SessionWithState | null>;
}

export interface MessageRepository {
  listBySession(sessionId: string): Promise<Array<ChatMessageRecord>>;
  listPageBySession(
    sessionId: string,
    options?: {
      limit?: number;
      cursor?: MessagePageCursor | null;
    },
  ): Promise<ChatMessagePageResult>;
  get(messageId: string): Promise<ChatMessageRecord | null>;
}

export interface ProviderExecutionPort {
  sendMessage(sessionId: string, content: string | SendMessageInput): Promise<MessageStartResult>;
  getActiveGeneration?(sessionId: string): { eventId: string; runId: string } | null;
  steerActiveTurn(sessionId: string, content: string | SendMessageInput): Promise<void>;
  cancelGeneration(sessionId: string): Promise<void>;
  compactSession?(sessionId: string, instructions?: string): Promise<void>;
  warmupAcpProcess?(agentId: string, workdir?: string): Promise<void>;
  getAcpProcessConfigOptions?(agentId: string, workdir?: string): Promise<unknown>;
  runAcpDebugAction?(request: AcpDebugRequest): Promise<AcpDebugRunResult>;
  getAcpAgentDiagnostics?(agentId: string, workdir?: string | null): Promise<AcpAgentDiagnostics>;
  setAcpWorkdir?(conversationId: string, agentId: string, workdir: string | null): Promise<void>;
  getAcpWorkdir?(conversationId: string, agentId: string): Promise<string>;
  getAcpProcessModes?(agentId: string, workdir?: string): Promise<unknown>;
  setAcpPreferredProcessMode?(agentId: string, modeId: string): Promise<void>;
  prepareAcpSession?(conversationId: string, agentId: string, workdir: string): Promise<void>;
  clearAcpSession?(sessionId: string): Promise<void>;
  /**
   * Release an ACP session's durable bindings before an ownership change
   * (delete/move): best-effort cancel of any active turn, then delete the
   * conversation's `acp_sessions` rows. No-op for sessions without an ACP
   * binding.
   */
  purgeAcpSessionData?(sessionId: string): Promise<void>;
  getAcpSessionModes?(conversationId: string): Promise<unknown>;
  setAcpSessionMode?(conversationId: string, modeId: string): Promise<void>;
  resolveAgentPermission?(requestId: string, granted: boolean): Promise<void>;
  getAcpSessionCursors?(conversationId: string): Promise<unknown>;
  forkAcpSessionAtCursor?(conversationId: string, cursorId?: string): Promise<unknown>;
  forkAcpSessionAtMessage?(conversationId: string, targetMessageId: string, newTitle?: string): Promise<unknown>;
  pushAcpSessionTitle?(conversationId: string, title: string): Promise<void>;
  archiveAcpSession?(conversationId: string, archived: boolean): Promise<void>;
  getAcpSessionStatus?(conversationId: string): Promise<string | null>;
  respondAcpAuthElicitation?(
    requestId: string,
    action: "accept" | "decline" | "cancel",
    content?: Record<string, string | number | boolean | Array<string>>,
  ): Promise<boolean>;
  generateCompletion?(input: {
    providerId: string;
    modelId: string;
    messages: Array<{
      role: "system" | "user" | "assistant";
      content: string;
    }>;
    temperature?: number;
    maxTokens?: number;
    abortSignal?: AbortSignal;
  }): Promise<string>;
  transcribeAudio?(
    providerId: string,
    modelId: string,
    audioBase64: string,
    mimeType: string,
    filename?: string,
  ): Promise<string>;
  respondToolInteraction(
    sessionId: string,
    messageId: string,
    toolCallId: string,
    response: ToolInteractionResponse,
  ): Promise<ToolInteractionResult>;
  testConnection(
    providerId: string,
    modelId?: string,
  ): Promise<{
    isOk: boolean;
    errorMsg: string | null;
  }>;
}

type ModelIdentity = {
  id: string;
  name?: string | null;
};

export interface ProviderCatalogPort {
  getProviderModels(providerId: string): Array<ModelIdentity>;
  getCustomModels(providerId: string): Array<ModelIdentity>;
  getAgentType(agentId: string): Promise<"argos" | "acp" | null>;
}

export interface SessionPermissionPort {
  clearSessionPermissions(sessionId: string): void;
}

export interface WindowEventPort {
  publish<T extends ArgosEventName>(name: T, payload: ArgosEventPayload<T>): void;
}
