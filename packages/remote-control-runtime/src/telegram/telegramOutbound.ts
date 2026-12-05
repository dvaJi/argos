import type { AssistantMessageBlock } from "@argos/shared/types/agent-interface";
import { TELEGRAM_OUTBOUND_TEXT_LIMIT } from "../types";

const EMPTY_TELEGRAM_TEXT = "(No text output)";

export const createTelegramDraftId = (): number => Math.max(1, Math.trunc(Math.random() * 2_000_000_000));

export const safeParseAssistantBlocks = (content: string): Array<AssistantMessageBlock> => {
  try {
    const parsed = JSON.parse(content) as Array<AssistantMessageBlock> | string;
    if (typeof parsed === "string") {
      return [
        {
          type: "content",
          content: parsed,
          status: "success",
          timestamp: Date.now(),
        },
      ];
    }
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return content.trim()
      ? [
          {
            type: "content",
            content: content.trim(),
            status: "success",
            timestamp: Date.now(),
          },
        ]
      : [];
  }
};

const collectText = (
  blocks: Array<AssistantMessageBlock>,
  predicate: (block: AssistantMessageBlock) => boolean,
): string =>
  blocks
    .flatMap((block) => {
      if (!predicate(block)) {
        return [];
      }
      const text = block.content?.trim() ?? "";
      return text ? [text] : [];
    })
    .join("\n\n")
    .trim();

export const extractTelegramDraftText = (blocks: Array<AssistantMessageBlock>): string =>
  collectText(blocks, (block) => block.type === "content" && typeof block.content === "string");

export const shouldSendTelegramDraft = (blocks: Array<AssistantMessageBlock>): boolean =>
  Boolean(extractTelegramDraftText(blocks));

export const extractTelegramStreamText = (blocks: Array<AssistantMessageBlock>): string => {
  const preferred = extractTelegramDraftText(blocks);

  if (preferred) {
    return preferred;
  }

  return collectText(
    blocks,
    (block) =>
      typeof block.content === "string" &&
      (block.type === "content" ||
        (block.type === "action" &&
          (block.action_type === "tool_call_permission" || block.action_type === "question_request"))),
  );
};

export const buildTelegramFinalText = (blocks: Array<AssistantMessageBlock>): string => {
  return extractTelegramStreamText(blocks) || EMPTY_TELEGRAM_TEXT;
};

export const chunkTelegramText = (text: string, limit: number = TELEGRAM_OUTBOUND_TEXT_LIMIT): Array<string> => {
  const normalized = text?.trim() || EMPTY_TELEGRAM_TEXT;
  if (normalized.length <= limit) {
    return [normalized];
  }

  const chunks: Array<string> = [];
  let remaining = normalized;

  while (remaining.length > limit) {
    const window = remaining.slice(0, limit);
    const splitIndex = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf("\n"), window.lastIndexOf(" "));
    const nextIndex = splitIndex > Math.floor(limit * 0.55) ? splitIndex : limit;
    const chunk = remaining.slice(0, nextIndex).trim();
    if (!chunk) {
      chunks.push(remaining.slice(0, limit));
      remaining = remaining.slice(limit).trim();
      continue;
    }
    chunks.push(chunk);
    remaining = remaining.slice(nextIndex).trim();
  }

  if (remaining) {
    chunks.push(remaining);
  }

  return chunks;
};
