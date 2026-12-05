// Turns the daemon's assistant blocks into what the phone renders. Stream snapshots and
// restored history go through the same conversion, so a pending permission prompt
// reappears after a relaunch exactly as it looked live.

export type ServerBlock = {
  type: string;
  content?: string;
  status?: string;
  action_type?: string;
  tool_call?: { id?: string; name?: string; params?: string };
  extra?: Record<string, unknown>;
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
};

export type MessagePart =
  | { kind: "markdown"; text: string }
  | { kind: "activity"; text: string }
  | { kind: "interaction"; interaction: Interaction }
  | { kind: "error"; text: string };

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  /** User text, or the assistant's concatenated reply text (used for copy/empty checks). */
  text: string;
  parts: Array<MessagePart>;
  state: "streaming" | "done" | "error";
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
    // Consecutive text blocks form one markdown document; consecutive tool calls show the latest.
    if (part.kind === "markdown" && last?.kind === "markdown") {
      last.text += part.text;
    } else if (part.kind === "activity" && last?.kind === "activity") {
      last.text = part.text;
    } else {
      parts.push(part);
    }
  };

  for (const block of blocks) {
    if (block.type === "content" && block.content) {
      push({ kind: "markdown", text: block.content });
    } else if (block.type === "tool_call") {
      push({ kind: "activity", text: block.tool_call?.name ? `Used ${block.tool_call.name}` : "Used a tool" });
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
    status === "granted" ? "granted" : status === "denied" ? "denied" : status === "pending" ? "pending" : "answered";
  return {
    kind,
    toolCallId,
    toolName: block.tool_call?.name ?? "",
    detail: summarizeParams(block.tool_call?.params),
    state: block.extra?.needsUserAction === false && state === "pending" ? "answered" : state,
    question: kind === "question" ? questionText(block) : null,
    options: kind === "question" ? questionOptions(block.extra?.questionOptions) : [],
  };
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
  return parts
    .filter((part): part is MessagePart & { kind: "markdown" } => part.kind === "markdown")
    .map((part) => part.text)
    .join("");
}

/** A message stored by the daemon (`sessions.restore`). */
export type StoredMessage = { id: string; role: string; content: string; status: string };

/**
 * Converts a stored message. `sessionWaiting` says whether the session can still take answers
 * (it is generating or blocked on the user); otherwise stored pending prompts are stale.
 */
export function parseStoredMessage(record: StoredMessage, sessionWaiting = true): ChatMessage {
  if (record.role === "user") {
    let text = record.content;
    try {
      const parsed = JSON.parse(record.content) as { text?: unknown };
      if (parsed && typeof parsed.text === "string") {
        text = parsed.text;
      }
    } catch {
      // plain-text content
    }
    return { id: record.id, role: "user", text, parts: [], state: "done" };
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
