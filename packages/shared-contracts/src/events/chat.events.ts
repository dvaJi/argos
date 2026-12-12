import zod from "zod";
import { AssistantMessageBlockSchema, EntityIdSchema, TimestampMsSchema, defineEventContract } from "../common";
import { StreamDeltaOpSchema } from "../streamDeltas";

const AgentPlanItemSchema = zod.object({
  step: zod.string(),
  status: zod.enum(["pending", "in_progress", "completed"]),
});

export const chatStreamUpdatedEvent = defineEventContract({
  name: "chat.stream.updated",
  payload: zod.object({
    kind: zod.literal("snapshot"),
    requestId: EntityIdSchema,
    sessionId: EntityIdSchema,
    messageId: EntityIdSchema,
    updatedAt: TimestampMsSchema,
    blocks: zod.array(AssistantMessageBlockSchema),
  }),
});

/**
 * Numbered changes to a streaming message, sent instead of `chat.stream.updated`
 * to sockets that subscribe to this event (docs/issues/stream-deltas). `seq`
 * counts per message from 1; seq 1 is a `reset`. A client that sees a gap asks
 * `chat.stream.resume` for what it missed.
 */
export const chatStreamDeltaPayloadSchema = zod.object({
  requestId: EntityIdSchema,
  sessionId: EntityIdSchema,
  messageId: EntityIdSchema,
  updatedAt: TimestampMsSchema,
  seq: zod.number().int().positive(),
  ops: zod.array(StreamDeltaOpSchema),
});

export const chatStreamDeltaEvent = defineEventContract({
  name: "chat.stream.delta",
  payload: chatStreamDeltaPayloadSchema,
});

export const chatStreamCompletedEvent = defineEventContract({
  name: "chat.stream.completed",
  payload: zod.object({
    requestId: EntityIdSchema,
    sessionId: EntityIdSchema,
    messageId: EntityIdSchema,
    completedAt: TimestampMsSchema,
  }),
});

export const chatStreamFailedEvent = defineEventContract({
  name: "chat.stream.failed",
  payload: zod.object({
    requestId: EntityIdSchema,
    sessionId: EntityIdSchema,
    messageId: EntityIdSchema,
    failedAt: TimestampMsSchema,
    error: zod.string(),
  }),
});

export const chatPlanUpdatedEvent = defineEventContract({
  name: "chat.plan.updated",
  payload: zod.object({
    sessionId: EntityIdSchema,
    messageId: EntityIdSchema,
    toolCallId: zod.string().optional(),
    plan: zod.array(AgentPlanItemSchema),
    explanation: zod.string().optional(),
    revision: zod.number().int().positive(),
    updatedAt: zod.string(),
  }),
});

export const chatPromptSuggestionsUpdatedEvent = defineEventContract({
  name: "chat.promptSuggestions.updated",
  payload: zod.object({
    sessionId: EntityIdSchema,
    messageId: EntityIdSchema,
    suggestions: zod.array(zod.string()),
    updatedAt: TimestampMsSchema,
  }),
});
