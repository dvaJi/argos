import type { SendMessageInput } from "@argos/shared/types/agent-interface";

/**
 * Metadata for a user message: the delivery tags (pending input id, command id)
 * that let restart recovery and command receipts find the message after a
 * crash. Undefined when the input carries none.
 */
export function deliveryMetadata(content: string | SendMessageInput): Record<string, string> | undefined {
  if (typeof content === "string" || !content.delivery) {
    return undefined;
  }
  const tags: Record<string, string> = {};
  if (content.delivery.pendingInputId) {
    tags.pendingInputId = content.delivery.pendingInputId;
  }
  if (content.delivery.commandId) {
    tags.commandId = content.delivery.commandId;
  }
  return Object.keys(tags).length > 0 ? tags : undefined;
}
