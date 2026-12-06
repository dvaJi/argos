import { createHash } from "node:crypto";
import type { MCPToolDefinition } from "@argos/shared/presenter";
import { resolvePromptCacheMode } from "@argos/backend-core";
import type { PromptCacheMode } from "@argos/backend-core";

type PromptCacheApiType = "openai_chat" | "openai_responses" | "anthropic";
type PromptCacheTtl = "5m";

interface PromptCacheBreakpointPlan {
  messageIndex: number;
  contentIndex: number;
}

export interface PromptCachePlan {
  mode: PromptCacheMode;
  ttl: PromptCacheTtl | null;
  cacheKey?: string;
  breakpointPlan?: PromptCacheBreakpointPlan;
}

export interface ResolvePromptCachePlanParams {
  providerId: string;
  apiType: PromptCacheApiType;
  modelId: string;
  messages: Array<unknown>;
  tools?: Array<MCPToolDefinition>;
  conversationId?: string;
}

type EphemeralCacheControl = { type: "ephemeral" };

const EPHEMERAL_CACHE_CONTROL: EphemeralCacheControl = { type: "ephemeral" };

type PromptCacheTextPart = {
  type: "text";
  text: string;
  cache_control?: EphemeralCacheControl;
};

type PromptCacheOpenAIMessage = {
  role: string;
  content?: string | Array<PromptCacheTextPart | Record<string, unknown>>;
};

type PromptCacheAnthropicMessage = {
  role: "user" | "assistant";
  content: string | Array<PromptCacheTextPart | Record<string, unknown>>;
};

type AnthropicTextBlockWithCache = PromptCacheTextPart & {
  cache_control?: EphemeralCacheControl;
};

function normalizeId(value: string | undefined): string {
  return value?.trim().toLowerCase() ?? "";
}

function buildPromptCacheKey(providerId: string, modelId: string, conversationId?: string): string | undefined {
  const normalizedConversationId = conversationId?.trim();
  if (!normalizedConversationId) {
    return undefined;
  }

  const digest = createHash("sha256")
    .update(`${normalizeId(providerId)}:${normalizeId(modelId)}:${normalizedConversationId}`)
    .digest("hex")
    .slice(0, 20);

  return `argos:${normalizeId(providerId)}:${normalizeId(modelId)}:${digest}`;
}

function findOpenAIChatBreakpoint(messages: Array<PromptCacheOpenAIMessage>): PromptCacheBreakpointPlan | undefined {
  let prefixEnd = messages.length;

  while (prefixEnd > 0) {
    const role = messages[prefixEnd - 1]?.role;
    if (role === "user" || role === "tool") {
      prefixEnd -= 1;
      continue;
    }
    break;
  }

  for (let messageIndex = prefixEnd - 1; messageIndex >= 0; messageIndex -= 1) {
    const message = messages[messageIndex];
    if (!message || message.role === "tool") {
      continue;
    }

    const content = "content" in message ? message.content : undefined;
    if (typeof content === "string") {
      if (content.trim()) {
        return { messageIndex, contentIndex: 0 };
      }
      continue;
    }

    if (!Array.isArray(content)) {
      continue;
    }

    for (let contentIndex = content.length - 1; contentIndex >= 0; contentIndex -= 1) {
      const part = content[contentIndex];
      if (part?.type === "text" && typeof part.text === "string" && part.text.trim()) {
        return { messageIndex, contentIndex };
      }
    }
  }

  return undefined;
}

function findAnthropicBreakpoint(messages: Array<PromptCacheAnthropicMessage>): PromptCacheBreakpointPlan | undefined {
  let prefixEnd = messages.length;

  while (prefixEnd > 0) {
    const role = messages[prefixEnd - 1]?.role;
    if (role === "user") {
      prefixEnd -= 1;
      continue;
    }
    break;
  }

  for (let messageIndex = prefixEnd - 1; messageIndex >= 0; messageIndex -= 1) {
    const message = messages[messageIndex];
    if (!message) {
      continue;
    }

    const content = message.content;
    if (typeof content === "string") {
      if (content.trim()) {
        return { messageIndex, contentIndex: 0 };
      }
      continue;
    }

    if (!Array.isArray(content)) {
      continue;
    }

    for (let contentIndex = content.length - 1; contentIndex >= 0; contentIndex -= 1) {
      const block = content[contentIndex];
      if (block?.type === "text" && typeof block.text === "string" && block.text.trim()) {
        return { messageIndex, contentIndex };
      }
    }
  }

  return undefined;
}

export function resolvePromptCachePlan(params: ResolvePromptCachePlanParams): PromptCachePlan {
  const mode = resolvePromptCacheMode(params.providerId, params.modelId);

  if (mode === "disabled") {
    return { mode, ttl: null };
  }

  if (mode === "openai_implicit") {
    return {
      mode,
      ttl: null,
      cacheKey: buildPromptCacheKey(params.providerId, params.modelId, params.conversationId),
    };
  }

  if (mode === "anthropic_auto") {
    return {
      mode,
      ttl: "5m",
    };
  }

  const breakpointPlan =
    params.apiType === "anthropic"
      ? findAnthropicBreakpoint(params.messages as Array<PromptCacheAnthropicMessage>)
      : findOpenAIChatBreakpoint(params.messages as Array<PromptCacheOpenAIMessage>);

  return {
    mode,
    ttl: "5m",
    breakpointPlan,
  };
}

export function applyOpenAIChatExplicitCacheBreakpoint(
  messages: Array<PromptCacheOpenAIMessage>,
  plan: PromptCachePlan,
): Array<PromptCacheOpenAIMessage> {
  if (plan.mode !== "anthropic_explicit" || !plan.breakpointPlan) {
    return messages;
  }

  const { messageIndex, contentIndex } = plan.breakpointPlan;
  const target = messages[messageIndex];

  if (!target || !("content" in target)) {
    return messages;
  }

  const content = target.content;
  let nextContent: PromptCacheOpenAIMessage["content"] = content as PromptCacheOpenAIMessage["content"];

  if (typeof content === "string") {
    if (!content.trim() || contentIndex !== 0) {
      return messages;
    }

    nextContent = [
      {
        type: "text",
        text: content,
        cache_control: EPHEMERAL_CACHE_CONTROL,
      } satisfies PromptCacheTextPart,
    ];
  } else if (Array.isArray(content)) {
    nextContent = content.map((part, index) => {
      if (index !== contentIndex || part?.type !== "text" || typeof part.text !== "string" || !part.text.trim()) {
        return part;
      }

      return {
        type: "text",
        text: part.text,
        cache_control: EPHEMERAL_CACHE_CONTROL,
      } satisfies PromptCacheTextPart;
    }) as PromptCacheOpenAIMessage["content"];
  } else {
    return messages;
  }

  return messages.map((message, index) =>
    index === messageIndex
      ? ({
          ...message,
          content: nextContent,
        } as PromptCacheOpenAIMessage)
      : message,
  );
}

export function applyAnthropicExplicitCacheBreakpoint(
  messages: Array<PromptCacheAnthropicMessage>,
  plan: PromptCachePlan,
): Array<PromptCacheAnthropicMessage> {
  if (plan.mode !== "anthropic_explicit" || !plan.breakpointPlan) {
    return messages;
  }

  const { messageIndex, contentIndex } = plan.breakpointPlan;
  const target = messages[messageIndex];

  if (!target) {
    return messages;
  }

  const content = target.content;
  let nextContent: PromptCacheAnthropicMessage["content"] = content;

  if (typeof content === "string") {
    if (!content.trim() || contentIndex !== 0) {
      return messages;
    }

    nextContent = [
      {
        type: "text",
        text: content,
        cache_control: EPHEMERAL_CACHE_CONTROL,
      } satisfies AnthropicTextBlockWithCache,
    ];
  } else if (Array.isArray(content)) {
    nextContent = content.map((block, index) => {
      if (index !== contentIndex || block?.type !== "text" || typeof block.text !== "string" || !block.text.trim()) {
        return block;
      }

      return {
        type: "text",
        text: block.text,
        cache_control: EPHEMERAL_CACHE_CONTROL,
      } satisfies AnthropicTextBlockWithCache;
    });
  } else {
    return messages;
  }

  return messages.map((message, index) =>
    index === messageIndex
      ? ({
          ...message,
          content: nextContent,
        } as PromptCacheAnthropicMessage)
      : message,
  );
}
