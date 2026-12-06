import type { MessageFile } from "@argos/shared/types/agent-interface";
import type { AgentPlanDisplayItem } from "@argos/shared/types/agent-plan";
import type { ToolCallImagePreview } from "@argos/shared/types/core/mcp";

export type DisplayMessageUsage = {
  context_usage: number;
  tokens_per_second: number;
  total_tokens: number;
  generation_time: number;
  first_token_time: number;
  reasoning_start_time: number;
  reasoning_end_time: number;
  input_tokens: number;
  output_tokens: number;
};

export type DisplayUserMessageTextBlock = {
  type: "text";
  content: string;
};

export type DisplayUserMessageCodeBlock = {
  type: "code";
  content: string;
  language: string;
};

export type DisplayUserMessageMentionBlock = {
  type: "mention";
  content: string;
  id: string;
  category: string;
};

export type DisplayUserMessageContent = {
  continue?: boolean;
  files: Array<MessageFile>;
  resources?: Array<unknown>;
  prompts?: Array<unknown>;
  links: Array<string>;
  think: boolean;
  search: boolean;
  text: string;
  content?: Array<DisplayUserMessageTextBlock | DisplayUserMessageMentionBlock | DisplayUserMessageCodeBlock>;
};

type DisplayAssistantMessageExtra = Record<string, string | number | Array<object> | boolean> & {
  needsUserAction?: boolean;
  permissionType?: "read" | "write" | "all" | "command";
  grantedPermissions?: "read" | "write" | "all" | "command";
  toolName?: string;
  serverName?: string;
  providerId?: string;
  permissionRequestId?: string;
  permissionRequest?: string;
  commandInfo?: string;
  rememberable?: boolean;
  questionHeader?: string;
  questionText?: string;
  questionOptions?:
    | Array<{
        label: string;
        description?: string;
      }>
    | string;
  questionMultiple?: boolean;
  questionCustom?: boolean;
  questionResolution?: "asked" | "replied" | "rejected";
  answerText?: string;
  answerMessageId?: string;
  elicitationRequestId?: string;
  elicitationPayload?: string;
  skillDraftAction?: string;
  skillDraftId?: string;
  skillDraftName?: string;
  skillDraftPreview?: string;
  skillDraftStatus?: string;
  skillDraftError?: string;
  internalTool?: boolean;
  plan_entries?: Array<AgentPlanDisplayItem>;
  plan_explanation?: string;
  plan_revision?: number;
  plan_updated_at?: string;
  subagentProgress?: string;
  subagentFinal?: string;
};

export type DisplayAssistantMessageBlock = {
  type:
    | "content"
    | "search"
    | "reasoning_content"
    | "plan"
    | "error"
    | "tool_call"
    | "action"
    | "image"
    | "video"
    | "audio"
    | "artifact-thinking"
    | "file_changes";
  id?: string;
  content?: string;
  extra?: DisplayAssistantMessageExtra;
  status: "success" | "loading" | "cancel" | "error" | "reading" | "optimizing" | "pending" | "granted" | "denied";
  timestamp: number;
  artifact?: {
    identifier: string;
    title: string;
    type:
      | "application/vnd.ant.code"
      | "text/markdown"
      | "text/html"
      | "image/svg+xml"
      | "application/vnd.ant.mermaid"
      | "application/vnd.ant.react";
    language?: string;
  };
  tool_call?: {
    id?: string;
    name?: string;
    params?: string;
    response?: string;
    rtkApplied?: boolean;
    rtkMode?: "rewrite" | "direct" | "bypass";
    rtkFallbackReason?: string;
    imagePreviews?: Array<ToolCallImagePreview>;
    server_name?: string;
    server_icons?: string;
    server_description?: string;
  };
  action_type?:
    | "tool_call_permission"
    | "maximum_tool_calls_reached"
    | "rate_limit"
    | "question_request"
    | "elicitation_request";
  image_data?: {
    data: string;
    mimeType: string;
  };
  reasoning_time?:
    | number
    | {
        start: number;
        end: number;
      };
  file_changes?: {
    files: Array<{ path: string; additions: number | null; deletions: number | null }>;
  };
};

type DisplayMessageBase = {
  id: string;
  role: "user" | "assistant";
  timestamp: number;
  updatedAt: number;
  avatar: string;
  name: string;
  model_name: string;
  model_id: string;
  model_provider: string;
  status: "sent" | "pending" | "error";
  error: string;
  usage: DisplayMessageUsage;
  parentId?: string;
  conversationId: string;
  is_variant: number;
  variants?: Array<DisplayMessage>;
  orderSeq: number;
  messageType?: "normal" | "compaction";
  compactionStatus?: "compacting" | "compacted";
  summaryUpdatedAt?: number | null;
};

export type DisplayUserMessage = DisplayMessageBase & {
  role: "user";
  content: DisplayUserMessageContent;
};

export type DisplayAssistantMessage = DisplayMessageBase & {
  role: "assistant";
  content: Array<DisplayAssistantMessageBlock>;
};

export type DisplayMessage = DisplayUserMessage | DisplayAssistantMessage;

export type MessageListItem = DisplayMessage;

export function isCompactionMessageItem(item: MessageListItem): boolean {
  return item.messageType === "compaction";
}
