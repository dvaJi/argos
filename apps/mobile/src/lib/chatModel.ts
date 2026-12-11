// Turns the daemon's assistant blocks into what the phone renders. Stream snapshots and
// restored history go through the same conversion, so a pending permission prompt
// reappears after a relaunch exactly as it looked live.

import { parseArtifactContent } from "./artifacts";
import type { Artifact, ArtifactMetadata } from "./artifacts";
import { parseElicitation } from "./elicitation";
import type { Elicitation } from "./elicitation";

export type ServerBlock = {
  type: string;
  content?: string;
  status?: string;
  action_type?: string;
  tool_call?: { id?: string; name?: string; params?: string };
  extra?: Record<string, unknown>;
  artifact?: ArtifactMetadata;
};

export type InteractionKind = "permission" | "question" | "elicitation";
/** `expired`: stored as pending, but the run that asked has ended (the session is no longer waiting). */
export type InteractionState = "pending" | "granted" | "denied" | "answered" | "expired";

export type Interaction = {
  kind: InteractionKind;
  toolCallId: string;
  toolName: string;
  /** One-line summary of what the tool will touch (path, command, URL). */
  detail: string;
  state: InteractionState;
  question: string | null;
  options: Array<string>;
  /** The question also takes a typed answer (Argos agents; off when `extra.questionCustom` is false). */
  allowCustom: boolean;
  /** Form or link for `elicitation` prompts (ACP agents). */
  elicitation: Elicitation | null;
};

/** What a tool call does, for its icon and the group summary. */
export type ToolCategory = "read" | "edit" | "command" | "search" | "web" | "other";

export type ToolCall = {
  /** Server tool call id; empty when the block has none. */
  id: string;
  name: string;
  category: ToolCategory;
  /** The most telling argument (command, path, query), if any. */
  detail: string;
  /** Ended in an error or a denied permission. */
  failed: boolean;
  /** Still running (the stream hasn't reported a result yet). */
  running: boolean;
};

export type MessagePart =
  | { kind: "markdown"; text: string }
  | { kind: "activity"; text: string }
  /** Consecutive tool calls, shown as one collapsible row. */
  | { kind: "tools"; tools: Array<ToolCall> }
  | { kind: "interaction"; interaction: Interaction }
  | { kind: "artifact"; artifact: Artifact }
  | { kind: "error"; text: string };

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  /** User text, or the assistant's concatenated reply text (used for copy/empty checks). */
  text: string;
  parts: Array<MessagePart>;
  state: "streaming" | "done" | "error";
  /** When the server stored it; null for messages only seen on the stream so far. */
  createdAt: number | null;
};

const INTERACTION_TYPES: Record<string, InteractionKind> = {
  tool_call_permission: "permission",
  question_request: "question",
  elicitation_request: "elicitation",
};

/** Builds the render parts of an assistant message, keeping server order. */
export function blocksToParts(blocks: Array<ServerBlock>, streaming: boolean): Array<MessagePart> {
  const parts: Array<MessagePart> = [];
  const push = (part: MessagePart) => {
    const last = parts.at(-1);
    // Consecutive text blocks form one markdown document; consecutive tool calls one group.
    if (part.kind === "markdown" && last?.kind === "markdown") {
      last.text += part.text;
    } else if (part.kind === "tools" && last?.kind === "tools") {
      last.tools.push(...part.tools);
    } else if (part.kind === "activity" && last?.kind === "activity") {
      last.text = part.text;
    } else {
      parts.push(part);
    }
  };

  for (const block of blocks) {
    if (block.type === "content" && (block.content || block.artifact)) {
      // Plain text keeps its exact whitespace: adjacent content blocks are one paragraph.
      if (!block.artifact && !block.content?.includes("<antArtifact")) {
        push({ kind: "markdown", text: block.content ?? "" });
      } else {
        for (const part of parseArtifactContent(block.content ?? "", block.status, block.artifact)) {
          if (part.kind === "text") {
            push({ kind: "markdown", text: part.text });
          } else {
            push({ kind: "artifact", artifact: part.artifact });
          }
        }
      }
    } else if (block.type === "artifact-thinking" && streaming && block.status === "loading") {
      push({ kind: "activity", text: "Generating artifact…" });
    } else if (block.type === "tool_call") {
      const name = block.tool_call?.name?.trim() || "tool";
      push({
        kind: "tools",
        tools: [
          {
            id: block.tool_call?.id ?? "",
            name,
            category: toolCategory(name),
            detail: summarizeParams(block.tool_call?.params),
            failed: block.status === "error" || block.status === "denied",
            running: block.status === "loading",
          },
        ],
      });
    } else if (block.type === "reasoning_content" && streaming && block.status === "loading") {
      push({ kind: "activity", text: "Thinking…" });
    } else if (block.type === "error" && block.content) {
      push({ kind: "error", text: block.content });
    } else if (block.type === "action" && block.action_type && INTERACTION_TYPES[block.action_type]) {
      const interaction = toInteraction(block);
      if (interaction) {
        push({ kind: "interaction", interaction });
      }
    }
  }
  return parts;
}

function toInteraction(block: ServerBlock): Interaction | null {
  const kind = INTERACTION_TYPES[block.action_type!];
  const elicitationId = typeof block.extra?.elicitationRequestId === "string" ? block.extra.elicitationRequestId : null;
  const toolCallId = block.tool_call?.id ?? elicitationId;
  if (!toolCallId) {
    return null;
  }
  const status = block.status ?? "pending";
  const state: InteractionState =
    status === "granted"
      ? "granted"
      : status === "denied"
        ? "denied"
        : status === "pending"
          ? "pending"
          : // `error`: the run that asked died (e.g. the daemon restarted), so nobody answered it.
            status === "error"
            ? "expired"
            : "answered";
  return {
    kind,
    toolCallId,
    toolName: block.tool_call?.name ?? "",
    detail: summarizeParams(block.tool_call?.params),
    state: block.extra?.needsUserAction === false && state === "pending" ? "answered" : state,
    question: kind === "question" ? questionText(block) : null,
    options: kind === "question" ? questionOptions(block.extra?.questionOptions) : [],
    allowCustom: kind === "question" && block.extra?.questionCustom !== false,
    elicitation: kind === "elicitation" ? parseElicitation(block.extra?.elicitationPayload) : null,
  };
}

const CATEGORY_PATTERNS: Array<[ToolCategory, RegExp]> = [
  ["command", /bash|shell|exec|command|terminal|powershell|\brun\b/i],
  ["web", /web|browse|https?:|url|\bfetch\b/i],
  ["search", /grep|search|find|glob|query/i],
  ["edit", /write|edit|patch|replace|create|delete|move|rename/i],
  ["read", /read|view|list|\b(cat|open|ls)\b/i],
];

/** Sorts a tool into a category by its name (Argos tools and ACP tool titles alike). */
export function toolCategory(name: string): ToolCategory {
  return CATEGORY_PATTERNS.find(([, pattern]) => pattern.test(name))?.[0] ?? "other";
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * One line for a group of tool calls, like the desktop's activity rows: "Read 2 files",
 * a lone command as the command itself, mixed groups joined ("Read 1 file, edited 2 files").
 */
export function toolSummary(tools: Array<ToolCall>): string {
  if (tools.length === 1 && tools[0].category === "command" && tools[0].detail) {
    return tools[0].detail;
  }
  const counts = new Map<ToolCategory, number>();
  for (const tool of tools) {
    counts.set(tool.category, (counts.get(tool.category) ?? 0) + 1);
  }
  const phrases = [...counts].map(([category, count]) => {
    switch (category) {
      case "read":
        return `read ${plural(count, "file", "files")}`;
      case "edit":
        return `edited ${plural(count, "file", "files")}`;
      case "command":
        return `ran ${plural(count, "command", "commands")}`;
      case "search":
        return count === 1 ? "searched" : `searched ${count} times`;
      case "web":
        return count === 1 ? "browsed the web" : `browsed ${count} pages`;
      case "other": {
        const names = [...new Set(tools.flatMap((tool) => (tool.category === "other" ? [tool.name] : [])))];
        return names.length === 1 ? `used ${names[0]}` : `used ${plural(count, "tool", "tools")}`;
      }
    }
  });
  const line = phrases.join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/**
 * React keys for an assistant message's parts that survive the stream reshaping them.
 * Parts only ever append, except the transient "Thinking…" line, so the n-th part of a
 * kind stays the n-th of that kind; tool groups keep their first call's id. Index keys
 * would shift every later part when Thinking disappears and replay their arrival.
 */
export function partKeys(parts: ReadonlyArray<MessagePart>): Array<string> {
  const seen = new Map<MessagePart["kind"], number>();
  return parts.map((part) => {
    if (part.kind === "tools" && part.tools[0]?.id) {
      return `tools:${part.tools[0].id}`;
    }
    if (part.kind === "interaction") {
      return `interaction:${part.interaction.toolCallId}`;
    }
    if (part.kind === "artifact") {
      const nth = seen.get("artifact") ?? 0;
      seen.set("artifact", nth + 1);
      return `artifact:${part.artifact.identifier || nth}`;
    }
    const nth = seen.get(part.kind) ?? 0;
    seen.set(part.kind, nth + 1);
    return `${part.kind}#${nth}`;
  });
}

/** The call a running group is busy with, for the live detail under its summary. */
export function runningTool(tools: ReadonlyArray<ToolCall>): ToolCall | undefined {
  // A loop, not findLast: older Hermes builds lack ES2023 array methods.
  for (let index = tools.length - 1; index >= 0; index--) {
    if (tools[index].running) {
      return tools[index];
    }
  }
  return undefined;
}

/** The most telling argument of a tool call: a path, command, URL or query. */
export function summarizeParams(params: string | undefined): string {
  if (!params) {
    return "";
  }
  try {
    const parsed = JSON.parse(params) as Record<string, unknown>;
    for (const key of ["command", "path", "file_path", "url", "query", "pattern"]) {
      const value = parsed[key];
      if (typeof value === "string" && value.trim()) {
        return value.trim().slice(0, 160);
      }
    }
  } catch {
    // not JSON
  }
  return params.slice(0, 160);
}

function questionText(block: ServerBlock): string | null {
  const header = typeof block.extra?.questionHeader === "string" ? block.extra.questionHeader.trim() : "";
  const text = typeof block.extra?.questionText === "string" ? block.extra.questionText.trim() : "";
  return [header, text].filter(Boolean).join("\n") || block.content || null;
}

function questionOptions(raw: unknown): Array<string> {
  let items: Array<unknown> = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        items = parsed;
      }
    } catch {
      items = [];
    }
  }
  return items
    .map((item) =>
      item && typeof item === "object" && typeof (item as { label?: unknown }).label === "string"
        ? (item as { label: string }).label.trim()
        : "",
    )
    .filter(Boolean);
}

export function replyText(parts: Array<MessagePart>): string {
  return parts.flatMap((part) => (part.kind === "markdown" ? [part.text] : [])).join("");
}

/** A message stored by the daemon (`sessions.restore`). */
export type StoredMessage = { id: string; role: string; content: string; status: string; createdAt?: number };

/**
 * Converts a stored message. `sessionWaiting` says whether the session can still take answers
 * (it is generating or blocked on the user); otherwise stored pending prompts are stale.
 */
export function parseStoredMessage(record: StoredMessage, sessionWaiting = true): ChatMessage {
  if (record.role === "user") {
    let text = record.content;
    try {
      const parsed = JSON.parse(record.content) as { text?: unknown; files?: unknown };
      if (parsed && typeof parsed.text === "string") {
        const photos = Array.isArray(parsed.files)
          ? parsed.files.filter((file: { mimeType?: unknown }) => String(file?.mimeType ?? "").startsWith("image/"))
              .length
          : 0;
        text = attachmentNote(parsed.text, photos);
      }
    } catch {
      // plain-text content
    }
    return { id: record.id, role: "user", text, parts: [], state: "done", createdAt: record.createdAt ?? null };
  }
  let blocks: Array<ServerBlock>;
  try {
    blocks = JSON.parse(record.content) as Array<ServerBlock>;
  } catch {
    blocks = [{ type: "content", content: record.content }];
  }
  const parts = blocksToParts(blocks, false).map((part) =>
    !sessionWaiting && part.kind === "interaction" && part.interaction.state === "pending"
      ? { ...part, interaction: { ...part.interaction, state: "expired" as const } }
      : part,
  );
  const hasError = parts.some((part) => part.kind === "error");
  return {
    id: record.id,
    role: "assistant",
    text: replyText(parts),
    parts,
    createdAt: record.createdAt ?? null,
    state:
      record.status === "pending" && sessionWaiting
        ? "streaming"
        : record.status === "error" || (hasError && !replyText(parts))
          ? "error"
          : "done",
  };
}

/** Pending prompts across a conversation, newest last. */
export function pendingInteractions(
  messages: Array<ChatMessage>,
): Array<{ messageId: string; interaction: Interaction }> {
  const pending: Array<{ messageId: string; interaction: Interaction }> = [];
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.kind === "interaction" && part.interaction.state === "pending") {
        pending.push({ messageId: message.id, interaction: part.interaction });
      }
    }
  }
  return pending;
}

/**
 * Applies a stream snapshot to a message's parts. ACP agents publish a prompt (permission or
 * elicitation) as a snapshot holding only that block; keep the reply so far and add or update
 * the prompt instead of replacing everything with it.
 */
export function applySnapshot(current: Array<MessagePart>, next: Array<MessagePart>): Array<MessagePart> {
  const promptsOnly = next.length > 0 && next.every((part) => part.kind === "interaction");
  if (!promptsOnly || current.length === 0) {
    return next;
  }
  const merged = current.slice();
  for (const part of next) {
    if (part.kind !== "interaction") {
      continue;
    }
    const index = merged.findIndex(
      (existing) => existing.kind === "interaction" && existing.interaction.toolCallId === part.interaction.toolCallId,
    );
    if (index === -1) {
      merged.push(part);
    } else {
      merged[index] = part;
    }
  }
  return merged;
}

/**
 * Merges a fresh newest-N window (`sessions.restore`) into the current list, keeping earlier
 * pages the user loaded. Everything before the window's first message survives; the window
 * replaces the rest (dropping optimistic rows and messages deleted inside it). `kept` says
 * whether older rows survived: if so the paging cursor still points before them; if not it
 * must restart from the window's cursor.
 */
export function mergeHistory(
  current: Array<ChatMessage>,
  window: Array<ChatMessage>,
): { messages: Array<ChatMessage>; kept: boolean } {
  const first = window[0];
  const index = first ? current.findIndex((message) => message.id === first.id) : -1;
  if (index <= 0) {
    return { messages: window, kept: false };
  }
  return { messages: [...current.slice(0, index), ...window], kept: true };
}

/** Prepends an older page, skipping anything already shown. */
export function prependPage(current: Array<ChatMessage>, page: Array<ChatMessage>): Array<ChatMessage> {
  const shown = new Set(current.map((message) => message.id));
  return [...page.filter((message) => !shown.has(message.id)), ...current];
}

/** A user message's text plus a note for attached photos (the phone doesn't show the images). */
export function attachmentNote(text: string, photos: number): string {
  if (photos === 0) {
    return text;
  }
  const note = photos === 1 ? "[1 photo]" : `[${photos} photos]`;
  return text
    ? `${text}
${note}`
    : note;
}

/**
 * Whether a daemon session status means a turn is open: working, or waiting on the user.
 * The daemon sets it as a turn starts (also one it starts from the queue, before any output
 * streams), so the composer uses it to queue instead of sending to a busy session.
 */
export function isRunningStatus(status: unknown): boolean {
  return status === "generating" || status === "blocked";
}
