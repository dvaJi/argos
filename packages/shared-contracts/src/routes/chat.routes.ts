import zod from "zod";
import {
  CommandIdSchema,
  EntityIdSchema,
  SendMessageInputSchema,
  ToolInteractionResponseSchema,
  ToolInteractionResultSchema,
  defineRouteContract,
} from "../common";
import { chatStreamDeltaPayloadSchema } from "../events/chat.events";

export const chatSendMessageRoute = defineRouteContract({
  name: "chat.sendMessage",
  input: zod.object({
    sessionId: EntityIdSchema,
    content: zod.union([zod.string(), SendMessageInputSchema]),
    /** Client-generated id: a retry with the same id returns the first result (command receipts). */
    commandId: CommandIdSchema.optional(),
  }),
  output: zod.object({
    accepted: zod.boolean(),
    requestId: EntityIdSchema.nullable(),
    messageId: EntityIdSchema.nullable(),
    /** True when the session was busy and the message joined its pending queue instead. */
    queued: zod.boolean().optional(),
    pendingInputId: EntityIdSchema.nullable().optional(),
  }),
});

export const chatSteerActiveTurnRoute = defineRouteContract({
  name: "chat.steerActiveTurn",
  input: zod.object({
    sessionId: EntityIdSchema,
    content: zod.union([zod.string(), SendMessageInputSchema]),
  }),
  output: zod.object({
    accepted: zod.boolean(),
  }),
});

export const chatStopStreamRoute = defineRouteContract({
  name: "chat.stopStream",
  input: zod
    .object({
      sessionId: EntityIdSchema.optional(),
      requestId: EntityIdSchema.optional(),
    })
    .refine((value) => Boolean(value.sessionId || value.requestId), {
      message: "sessionId or requestId is required",
    }),
  output: zod.object({
    stopped: zod.boolean(),
  }),
});

export const chatRespondToolInteractionRoute = defineRouteContract({
  name: "chat.respondToolInteraction",
  input: zod.object({
    sessionId: EntityIdSchema,
    messageId: EntityIdSchema,
    toolCallId: EntityIdSchema,
    response: ToolInteractionResponseSchema,
  }),
  output: zod
    .object({
      accepted: zod.literal(true),
    })
    .extend(ToolInteractionResultSchema.shape),
});

/**
 * What a delta client missed on one streaming message (docs/issues/stream-deltas):
 * the deltas after `afterSeq` while the daemon still has them, else one `reset`
 * delta with the current snapshot. Empty when the stream is not active.
 */
export const chatStreamResumeRoute = defineRouteContract({
  name: "chat.stream.resume",
  input: zod.object({
    messageId: EntityIdSchema,
    afterSeq: zod.number().int().nonnegative(),
  }),
  output: zod.object({
    events: zod.array(chatStreamDeltaPayloadSchema),
  }),
});
