import type { DisplayAssistantMessageBlock } from "#/components/chat/messageListItems";

export type AssistantRenderItem =
  | {
      kind: "block";
      key: string;
      block: DisplayAssistantMessageBlock;
    }
  | {
      /** Consecutive tool calls and reasoning, shown as one summary line. */
      kind: "activity-run";
      key: string;
      blocks: Array<DisplayAssistantMessageBlock>;
    };

export type BuildAssistantRenderItemsOptions = {
  blocks: Array<DisplayAssistantMessageBlock>;
  messageId: string;
  messageUpdatedAt: number;
  /** Settled history is re-sorted by timestamp; a live stream keeps arrival order. */
  isSettled: boolean;
  /** "Continued" markers are visible (user setting); otherwise they render nothing. */
  showContinueMarkers?: boolean;
  isInternalToolCall?: (block: DisplayAssistantMessageBlock) => boolean;
};

export type ActivityDurationLabels = {
  day: string;
  hour: string;
  minute: string;
  second: string;
};

const isFiniteTimestamp = (value: number): boolean => Number.isFinite(value) && value >= 0;

const RATE_LIMIT_VISIBILITY_WINDOW_MS = 180_000;

/**
 * Action blocks that render nothing must not split activity runs (nor remain
 * as invisible standalone items): placeholder actions without `needContinue`
 * (MessageBlockAction shows them only as optional "Continued" markers;
 * question_request actions always stay visible via
 * MessageBlockQuestionRequest) and rate-limit blocks long past their window.
 */
const isInvisibleAction = (
  block: DisplayAssistantMessageBlock,
  messageUpdatedAt: number,
  showContinueMarkers: boolean,
): boolean => {
  if (block.type !== "action") {
    return false;
  }
  if (block.action_type === "rate_limit") {
    return messageUpdatedAt - block.timestamp >= RATE_LIMIT_VISIBILITY_WINDOW_MS;
  }
  if (block.action_type === "question_request") {
    return false;
  }
  return !block.extra?.needContinue && !showContinueMarkers;
};

export const buildBlockKey = (block: DisplayAssistantMessageBlock, messageId: string, index: number): string => {
  const stableId = block.id ?? block.tool_call?.id;
  if (!stableId) {
    return `${messageId}:${index}`;
  }
  // A tool_call and its permission/question action can share the same toolCallId.
  // They are distinct siblings, so the key must include the block kind (and the
  // action subtype) or React sees duplicate keys.
  return `${messageId}:${block.type}:${block.action_type ?? "block"}:${stableId}`;
};

/**
 * Pi streams status transitions (pending -> completed) as separate blocks that
 * share the same stable ID. Without deduplication these collide as duplicate
 * React keys. We keep the last occurrence per (type, stableId) so the completed
 * version supersedes the pending one at the original position.
 *
 * Plan blocks share one logical identity: the ACP mapper emits a fresh,
 * id-less plan block on every plan update notification (one per status
 * transition). Without this, history shows one plan card per update.
 */
const deduplicateBlocks = (blocks: Array<DisplayAssistantMessageBlock>): Array<DisplayAssistantMessageBlock> => {
  const keyToIndex = new Map<string, number>();
  const result: Array<DisplayAssistantMessageBlock> = [];

  for (const block of blocks) {
    const stableId = block.id ?? block.tool_call?.id ?? (block.type === "plan" ? "__plan__" : undefined);
    if (!stableId) {
      result.push(block);
      continue;
    }
    const dedupKey = block.type === "plan" ? "plan" : `${block.type}:${stableId}`;
    const existing = keyToIndex.get(dedupKey);
    if (existing !== undefined) {
      // Plan updates supersede with the latest entries but keep the earliest
      // timestamp so the card stays where the plan was first announced.
      result[existing] =
        block.type === "plan" ? { ...block, timestamp: Math.min(block.timestamp, result[existing].timestamp) } : block;
    } else {
      keyToIndex.set(dedupKey, result.length);
      result.push(block);
    }
  }

  return result;
};

type OrderedBlock = {
  block: DisplayAssistantMessageBlock;
  index: number;
};

/**
 * Chronological order is the source of truth for settled history: persisted
 * block order may lag the original stream order. Blocks with missing/invalid
 * timestamps keep their relative order at the end.
 */
const compareByTimestamp = (a: OrderedBlock, b: OrderedBlock): number => {
  const ta =
    isFiniteTimestamp(a.block.timestamp) && a.block.timestamp > 0 ? a.block.timestamp : Number.POSITIVE_INFINITY;
  const tb =
    isFiniteTimestamp(b.block.timestamp) && b.block.timestamp > 0 ? b.block.timestamp : Number.POSITIVE_INFINITY;
  return ta - tb || a.index - b.index;
};

const isLiveStatus = (block: DisplayAssistantMessageBlock): boolean =>
  block.status === "loading" || block.status === "pending";

const isReasoning = (block: DisplayAssistantMessageBlock): boolean =>
  block.type === "reasoning_content" || block.type === "artifact-thinking";

const hasText = (block: DisplayAssistantMessageBlock): boolean =>
  typeof block.content === "string" && block.content.trim().length > 0;

/**
 * Turns a message's blocks into what the chat renders, identically for a live
 * stream and for settled history so a turn ending never reshuffles the layout.
 *
 * Consecutive tool calls and reasoning collapse into one "activity run"
 * ("Read 6 files · Ran 1 command"); narrative text, plans, questions, media and
 * other visible blocks break runs and render on their own. Blocks that render
 * nothing (placeholder actions, expired rate limits, empty text) are dropped
 * without splitting a run.
 *
 * A run's key is anchored on its first block, so the row keeps its identity
 * (and its animations) while the run grows during streaming.
 */
export const buildAssistantRenderItems = ({
  blocks: rawBlocks,
  messageId,
  messageUpdatedAt,
  isSettled,
  showContinueMarkers = false,
  isInternalToolCall,
}: BuildAssistantRenderItemsOptions): Array<AssistantRenderItem> => {
  const blocks = deduplicateBlocks(rawBlocks);
  const ordered: Array<OrderedBlock> = blocks.map((block, index) => ({ block, index }));
  if (isSettled) {
    ordered.sort(compareByTimestamp);
  }

  const items: Array<AssistantRenderItem> = [];
  let run: Array<OrderedBlock> = [];

  const flushRun = () => {
    const first = run[0];
    if (!first) {
      return;
    }
    items.push({
      kind: "activity-run",
      key: `run:${buildBlockKey(first.block, messageId, first.index)}`,
      blocks: run.map((entry) => entry.block),
    });
    run = [];
  };

  for (const entry of ordered) {
    const { block, index } = entry;
    if (block.type === "tool_call") {
      if (!isInternalToolCall?.(block)) {
        run.push(entry);
      }
      continue;
    }
    if (isReasoning(block)) {
      // Empty settled reasoning is noise; a live one is "Thinking".
      if (hasText(block) || isLiveStatus(block)) {
        run.push(entry);
      }
      continue;
    }
    if (isInvisibleAction(block, messageUpdatedAt, showContinueMarkers)) {
      continue;
    }
    if (block.type === "content" && !hasText(block)) {
      continue;
    }
    flushRun();
    items.push({ kind: "block", key: buildBlockKey(block, messageId, index), block });
  }
  flushRun();
  return items;
};

export const formatActivityDuration = (durationMs: number, labels: ActivityDurationLabels): string => {
  const safeDurationMs = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
  let remainingSeconds = Math.floor(safeDurationMs / 1000);
  const days = Math.floor(remainingSeconds / 86_400);
  remainingSeconds %= 86_400;
  const hours = Math.floor(remainingSeconds / 3600);
  remainingSeconds %= 3600;
  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds % 60;

  const parts = [
    days > 0 ? `${days}${labels.day}` : "",
    hours > 0 ? `${hours}${labels.hour}` : "",
    minutes > 0 ? `${minutes}${labels.minute}` : "",
    seconds > 0 || (days === 0 && hours === 0 && minutes === 0) ? `${seconds}${labels.second}` : "",
  ];
  return parts.filter(Boolean).join(" ").trimEnd();
};
