import type { DisplayAssistantMessageBlock } from "#/components/chat/messageListItems";
import {
  DURATION_LABELS,
  isReasoningBlock,
  toolCommand,
  toolFile,
  toolKind,
  toolPath,
  writeVerb,
} from "./activityKinds";
import type { ToolKind } from "./activityKinds";
import { formatActivityDuration } from "./messageActivityGroups";

/**
 * One phrase of an activity summary line: "Read 6 files", "Edited duration.ts",
 * "Thought for 4s". `key` is stable for the life of the run (one per kind), so
 * the phrase updates in place — the count rolls, the label crossfades.
 */
export interface SummarySegment {
  key: "thought" | ToolKind;
  /** Dim lead word(s): "Read", "Ran", "Thought for". */
  verb: string;
  /** Counted object: rendered as a rolling number + noun. */
  count?: { value: number; one: string; many: string };
  /** Named object instead of a count: a file name or a duration. */
  object?: string;
  /** Something of this kind is still in flight. */
  running: boolean;
  /** Something of this kind failed or was denied. */
  failed: boolean;
}

export interface ActivityRunSummary {
  segments: Array<SummarySegment>;
  /** What the in-flight tool is doing right now (command, file, tool name). */
  activeDetail: string | null;
}

const isLive = (block: DisplayAssistantMessageBlock): boolean =>
  block.status === "loading" || block.status === "pending";

const isFailed = (block: DisplayAssistantMessageBlock): boolean =>
  block.status === "error" || block.status === "denied";

const NOUNS: Record<Exclude<ToolKind, "write">, { verb: string; one: string; many: string }> = {
  command: { verb: "Ran", one: "command", many: "commands" },
  search: { verb: "Searched", one: "pattern", many: "patterns" },
  read: { verb: "Read", one: "file", many: "files" },
  tool: { verb: "Used", one: "tool", many: "tools" },
};

const truncate = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;

/** Sums reasoning time across thinking blocks. */
const sumReasoningMs = (blocks: Array<DisplayAssistantMessageBlock>): number => {
  let total = 0;
  for (const block of blocks) {
    const range = block.reasoning_time;
    if (range && typeof range === "object" && typeof range.start === "number" && typeof range.end === "number") {
      total += Math.max(0, range.end - range.start);
    }
  }
  return total;
};

/** Distinct files touched, or the call count when tools don't name files. */
const objectCount = (blocks: Array<DisplayAssistantMessageBlock>): number => {
  const files = new Set<string>();
  let unnamed = 0;
  for (const block of blocks) {
    const file = toolPath(block);
    if (file) {
      files.add(file);
    } else {
      unnamed += 1;
    }
  }
  return Math.max(files.size + unnamed, 1);
};

const thoughtSegment = (blocks: Array<DisplayAssistantMessageBlock>): SummarySegment => {
  const running = blocks.some(isLive);
  if (running) {
    return { key: "thought", verb: "Thinking", running, failed: false };
  }
  const totalMs = sumReasoningMs(blocks);
  return totalMs >= 1000
    ? {
        key: "thought",
        verb: "Thought for",
        object: formatActivityDuration(totalMs, DURATION_LABELS),
        running,
        failed: false,
      }
    : { key: "thought", verb: "Thought", running, failed: false };
};

const writeSegment = (blocks: Array<DisplayAssistantMessageBlock>): SummarySegment => {
  const verbs = new Set(blocks.map(writeVerb));
  const verb = verbs.size === 1 ? [...verbs][0] : "Edited";
  const paths = new Set(blocks.map(toolPath));
  const running = blocks.some(isLive);
  const failed = blocks.some(isFailed);
  const onlyPath = paths.size === 1 ? [...paths][0] : "";
  const onlyFile = onlyPath ? toolFile(blocks[0]) : null;
  return onlyFile
    ? { key: "write", verb, object: truncate(onlyFile, 48), running, failed }
    : { key: "write", verb, count: { value: objectCount(blocks), one: "file", many: "files" }, running, failed };
};

const toolSegment = (kind: Exclude<ToolKind, "write">, blocks: Array<DisplayAssistantMessageBlock>): SummarySegment => {
  const noun = NOUNS[kind];
  const running = blocks.some(isLive);
  const failed = blocks.some(isFailed);
  if (kind === "tool" && blocks.length === 1) {
    const name = (blocks[0]?.tool_call?.name ?? "").trim().replaceAll(/[_-]+/g, " ");
    if (name) {
      return { key: kind, verb: "Called", object: truncate(name, 40), running, failed };
    }
  }
  const value = kind === "read" ? objectCount(blocks) : blocks.length;
  return { key: kind, verb: noun.verb, count: { value, one: noun.one, many: noun.many }, running, failed };
};

const activeDetailFor = (block: DisplayAssistantMessageBlock | undefined): string | null => {
  if (!block || block.type !== "tool_call" || !isLive(block)) {
    return null;
  }
  const detail = toolCommand(block) || toolFile(block);
  return detail ? truncate(detail.replaceAll(/\s+/g, " ").trim(), 60) : null;
};

/**
 * Summarises an activity run into phrases, ordered by when each kind first
 * appeared — so new phrases append on the right and existing ones never move.
 */
export const summarizeActivityRun = (blocks: Array<DisplayAssistantMessageBlock>): ActivityRunSummary => {
  const byKind = new Map<SummarySegment["key"], Array<DisplayAssistantMessageBlock>>();
  for (const block of blocks) {
    const key: SummarySegment["key"] = isReasoningBlock(block) ? "thought" : toolKind(block);
    const list = byKind.get(key);
    if (list) {
      list.push(block);
    } else {
      byKind.set(key, [block]);
    }
  }
  const segments = [...byKind].map(([key, kindBlocks]) => {
    if (key === "thought") {
      return thoughtSegment(kindBlocks);
    }
    if (key === "write") {
      return writeSegment(kindBlocks);
    }
    return toolSegment(key, kindBlocks);
  });
  const lastTool = blocks.findLast((block) => block.type === "tool_call" && isLive(block));
  return { segments, activeDetail: activeDetailFor(lastTool) };
};
