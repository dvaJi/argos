import type {
  IFilePresenter,
  ILlmProviderPresenter,
  IWindowPresenter,
  IYoBrowserPresenter,
} from "@argos/shared/presenter";
import type {
  ArgosSubagentMeta,
  ArgosSubagentSlot,
  AgentTapeAnchorResult,
  AgentTapeAnchorsOptions,
  AgentTapeInfo,
  AgentTapeSearchOptions,
  AgentTapeSearchResult,
  PermissionMode,
  SendMessageInput,
  SessionGenerationSettings,
  SessionKind,
} from "@argos/shared/types/agent-interface";
import type { ISkillPresenter } from "@argos/shared/types/skill";

export interface ConversationSessionInfo {
  sessionId: string;
  agentId: string;
  agentName: string;
  agentType: "argos" | "acp" | null;
  providerId: string;
  modelId: string;
  projectDir: string | null;
  permissionMode: PermissionMode;
  generationSettings: SessionGenerationSettings | null;
  disabledAgentTools: Array<string>;
  activeSkills: Array<string>;
  sessionKind: SessionKind;
  parentSessionId: string | null;
  subagentEnabled: boolean;
  subagentMeta: ArgosSubagentMeta | null;
  availableSubagentSlots: Array<ArgosSubagentSlot>;
}

export interface CreateSubagentSessionInput {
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
}

export interface AgentToolRuntimePort {
  resolveConversationWorkdir(conversationId: string): Promise<string | null>;
  resolveConversationSessionInfo(conversationId: string): Promise<ConversationSessionInfo | null>;
  getTapeInfo?(conversationId: string): Promise<AgentTapeInfo>;
  searchTape?(
    conversationId: string,
    query: string,
    options?: AgentTapeSearchOptions,
  ): Promise<Array<AgentTapeSearchResult>>;
  listTapeAnchors?(conversationId: string, options?: AgentTapeAnchorsOptions): Promise<Array<AgentTapeAnchorResult>>;
  handoffTape?(conversationId: string, name: string, state?: Record<string, unknown>): Promise<AgentTapeAnchorResult>;
  createSubagentSession(input: CreateSubagentSessionInput): Promise<ConversationSessionInfo | null>;
  mergeSubagentTape?(parentSessionId: string, childSessionId: string, meta?: Record<string, unknown>): Promise<void>;
  discardSubagentTape?(parentSessionId: string, childSessionId: string, meta?: Record<string, unknown>): Promise<void>;
  sendConversationMessage(conversationId: string, content: string | SendMessageInput): Promise<void>;
  cancelConversation(conversationId: string): Promise<void>;
  getSkillPresenter(): ISkillPresenter;
  getYoBrowserToolHandler(): IYoBrowserPresenter["toolHandler"];
  getFilePresenter(): Pick<IFilePresenter, "getMimeType" | "prepareFileCompletely">;
  getLlmProviderPresenter(): Pick<
    ILlmProviderPresenter,
    "executeWithRateLimit" | "generateCompletionStandalone" | "generateImageStandalone"
  >;
  cacheImage?(data: string): Promise<string>;
  createSettingsWindow(): ReturnType<IWindowPresenter["createSettingsWindow"]>;
  sendToWindow(
    windowId: number,
    channel: string,
    ...args: Array<unknown>
  ): ReturnType<IWindowPresenter["sendToWindow"]>;
  getApprovedFilePaths(conversationId: string, requiredPermission?: "read" | "write" | "all"): Array<string>;
  consumeSettingsApproval(conversationId: string, toolName: string): boolean;
}
