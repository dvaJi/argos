import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { resolveModel } from "./agents";
import type { AgentSummary, ModelRef } from "./agents";
import { ArgosError } from "./argos";
import type { ArgosClient } from "./argos";
import { ensureAcpDraft } from "./acpDraft";
import { routeCommand } from "./commands";
import type { AcpDraft } from "./acpDraft";
import {
  applySnapshot,
  attachmentNote,
  blocksToParts,
  isRunningStatus,
  mergeHistory,
  parseStoredMessage,
  pendingInteractions,
  prependPage,
  replyText,
} from "./chatModel";
import type { ChatMessage, Interaction, ServerBlock, StoredMessage } from "./chatModel";
import type { ElicitationContent } from "./elicitation";
import { editAndResend, retryTurn } from "./sessionActions";

export const CHAT_EVENTS = [
  "chat.stream.updated",
  "chat.stream.completed",
  "chat.stream.failed",
  "chat.plan.updated",
  "sessions.updated",
  "sessions.status.changed",
  "sessions.pendingInputs.changed",
];

export type NewChatOptions = {
  agent: AgentSummary | null;
  /** Manual approval: the agent asks before every change (Argos agents only). */
  askBeforeChanges: boolean;
  /** Folder on the server the chat works in; null for none. */
  projectDir: string | null;
  /** Model for an Argos agent's new chat; null for the agent's default. */
  model: ModelRef | null;
};

export type InteractionResponse =
  | { kind: "permission"; granted: boolean }
  | { kind: "question_option"; optionLabel: string }
  | { kind: "question_custom"; answerText: string }
  | { kind: "elicitation"; action: "accept" | "decline" | "cancel"; content?: ElicitationContent };

const RESTORE_LIMIT = 100;
const PAGE_LIMIT = 50;

/** Daemon paging cursor: messages strictly older than this one. */
type PageCursor = { orderSeq: number; id: string };
type HistoryPage = { messages: Array<ChatMessage>; cursor: PageCursor | null };

/** Applies `update` to the assistant message with this id, appending an empty one first if it is new. */
function upsertAssistant(
  messages: Array<ChatMessage>,
  messageId: string,
  update: (message: ChatMessage) => ChatMessage,
): Array<ChatMessage> {
  const index = messages.findIndex((message) => message.id === messageId);
  if (index === -1) {
    const fresh: ChatMessage = {
      id: messageId,
      role: "assistant",
      text: "",
      parts: [],
      state: "streaming",
      createdAt: Date.now(),
    };
    return [...messages, update(fresh)];
  }
  const next = messages.slice();
  next[index] = update(messages[index]);
  return next;
}

function markInteraction(messages: Array<ChatMessage>, messageId: string, toolCallId: string): Array<ChatMessage> {
  return upsertAssistant(messages, messageId, (message) => ({
    ...message,
    parts: message.parts.map((part) =>
      part.kind === "interaction" && part.interaction.toolCallId === toolCallId
        ? { ...part, interaction: { ...part.interaction, state: "answered" } }
        : part,
    ),
  }));
}

/**
 * Sends one user turn, creating the chat session first when there is none. A new ACP chat that
 * already has a draft session (see `ensureAcpDraft`) runs its first turn there, so the agent and
 * its config options were already started for the chips; the daemon activates the draft.
 */
/** A file sent with a message; images carry a data: URL in `content` (what ACP agents read). */
export type OutgoingFile = { name: string; path: string; mimeType: string; size: number; content: string };

async function startTurn(
  client: ArgosClient,
  sessionId: string | null,
  text: string,
  options: NewChatOptions,
  files: Array<OutgoingFile> = [],
  draftSessionId: string | null = null,
): Promise<{ sessionId: string; messageId: string | null; queued: boolean }> {
  let activeSessionId = sessionId ?? draftSessionId;
  if (!activeSessionId) {
    const model = options.model ?? (await resolveModel(client, options.agent));
    const isArgosAgent = options.agent?.type !== "acp";
    const { session } = await client.route<{ session: { id: string } }>("sessions.create", {
      agentId: options.agent?.id ?? "argos",
      message: "",
      providerId: model.providerId,
      modelId: model.modelId,
      ...(options.projectDir && { projectDir: options.projectDir }),
      ...(isArgosAgent && options.askBeforeChanges && { manualApproval: true }),
    });
    activeSessionId = session.id;
  }
  // Idempotent: a send whose response was lost is retried without starting a second turn.
  const result = await routeCommand<{ accepted: boolean; messageId: string | null; queued?: boolean }>(
    client,
    "chat.sendMessage",
    {
      sessionId: activeSessionId,
      content: files.length > 0 ? { text, files } : text,
    },
  );
  if (!result.accepted) {
    throw new ArgosError("not_accepted", "Argos is busy with another reply. Try again shortly.");
  }
  return { sessionId: activeSessionId, messageId: result.messageId, queued: result.queued === true };
}

type StoredPage = { messages: Array<StoredMessage>; nextCursor: PageCursor | null; hasMore: boolean };

function toPage(result: StoredPage, sessionWaiting: boolean): HistoryPage {
  return {
    messages: result.messages
      .map((record) => parseStoredMessage(record, sessionWaiting))
      .filter((message) => message.role === "user" || message.parts.length > 0 || message.state === "streaming"),
    // The cursor comes from the raw page: the filter above may drop the oldest record.
    cursor: result.hasMore ? result.nextCursor : null,
  };
}

/** What the header shows about an open chat. */
export type SessionInfo = {
  title: string | null;
  agentId: string | null;
  projectDir: string | null;
  /** The chat's model (Argos agents). */
  model: ModelRef | null;
  pinned: boolean;
};

type StoredSession = {
  status?: string;
  title?: string;
  agentId?: string;
  projectDir?: string | null;
  providerId?: string;
  modelId?: string;
  isPinned?: boolean;
};

function toSessionInfo(session: StoredSession): SessionInfo {
  return {
    title: session.title?.trim() || null,
    agentId: session.agentId ?? null,
    projectDir: session.projectDir?.trim() || null,
    model: session.providerId && session.modelId ? { providerId: session.providerId, modelId: session.modelId } : null,
    pinned: session.isPinned === true,
  };
}

/** The newest messages of a session, or null when the session is gone. */
async function fetchHistory(
  client: ArgosClient,
  sessionId: string,
): Promise<(HistoryPage & { info: SessionInfo; running: boolean }) | null> {
  const result = await client.route<StoredPage & { session: StoredSession | null }>("sessions.restore", {
    sessionId,
    limit: RESTORE_LIMIT,
  });
  const { session } = result;
  if (!session) {
    return null;
  }
  const running = isRunningStatus(session.status);
  return {
    ...toPage(result, running),
    running,
    info: toSessionInfo(session),
  };
}

/** Messages older than `cursor`. Prompts in them are long settled, so none count as waiting. */
async function fetchOlder(client: ArgosClient, sessionId: string, cursor: PageCursor): Promise<HistoryPage> {
  const result = await client.route<StoredPage>("sessions.listMessagesPage", { sessionId, cursor, limit: PAGE_LIMIT });
  return toPage(result, false);
}

export function useArgosChat(client: ArgosClient, initialSessionId: string | null, options: NewChatOptions) {
  const [messages, setMessagesState] = useState<Array<ChatMessage>>([]);
  // Mirrors `messages` so merges can read the latest list outside a state updater.
  const messagesRef = useRef<Array<ChatMessage>>([]);
  const setMessages = useCallback((update: (current: Array<ChatMessage>) => Array<ChatMessage>) => {
    messagesRef.current = update(messagesRef.current);
    setMessagesState(messagesRef.current);
  }, []);
  // Older pages: where the next one starts, and whether one is loading.
  const cursorRef = useRef<PageCursor | null>(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(initialSessionId);
  // A new ACP chat gets a draft session so its model and mode chips work before the first
  // message; the first turn then runs in that draft (see `ensureAcpDraft`). The draft is
  // stored with the key it was requested for, so a result for a replaced agent or folder is
  // simply not read (during render, not by resetting state from an effect).
  const [draftFor, setDraftFor] = useState<{ key: string; draft: AcpDraft } | null>(null);
  const draftAgent = options.agent;
  const draftProjectDir = options.projectDir;
  const draftKey =
    !sessionId && draftAgent?.type === "acp" && draftProjectDir ? `${draftAgent.id}\u0000${draftProjectDir}` : null;
  const draft = draftKey && draftFor?.key === draftKey ? draftFor.draft : null;
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<SessionInfo | null>(null);
  const [sending, setSending] = useState(false);
  // The daemon's own view of the turn (`sessions.status.changed`, resynced on restore). It
  // flips to generating the moment a turn starts, including one the daemon starts from the
  // queue before any output streams, so the composer queues instead of sending. The
  // desktop decides the same way. Keyed by session so a switch never reads a stale flag.
  const [runState, setRunState] = useState<{ sessionId: string; running: boolean } | null>(null);
  const status = useSyncExternalStore(client.subscribeStatus, client.getStatus);
  const sessionIdRef = useRef(initialSessionId);

  useEffect(() => {
    if (status !== "online" || !draftKey || !draftAgent || !draftProjectDir || draft) {
      return;
    }
    const agentId = draftAgent.id;
    const projectDir = draftProjectDir;
    let cancelled = false;
    void ensureAcpDraft(client, agentId, projectDir).then((next) => {
      if (!cancelled && next) {
        setDraftFor({ key: draftKey, draft: next });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [client, draftAgent, draftProjectDir, draft, draftKey, status]);

  const restore = useCallback(async () => {
    const current = sessionIdRef.current;
    if (!current) {
      return;
    }
    try {
      const history = await fetchHistory(client, current);
      if (!history || sessionIdRef.current !== current) {
        return;
      }
      setInfo(history.info);
      setRunState({ sessionId: current, running: history.running });
      const merged = mergeHistory(messagesRef.current, history.messages);
      if (!merged.kept) {
        cursorRef.current = history.cursor;
        setHasOlder(history.cursor !== null);
      }
      setMessages(() => merged.messages);
    } catch (error_) {
      if (error_ instanceof ArgosError && error_.code !== "endpoint_unreachable") {
        setError(error_.message);
      }
    }
  }, [client, setMessages]);

  /** Rereads only what the header shows; the messages of a running turn stay untouched. */
  const refreshInfo = useCallback(async () => {
    const current = sessionIdRef.current;
    if (!current) {
      return;
    }
    try {
      const { items } = await client.route<{ items: Array<StoredSession> }>("sessions.getLightweightByIds", {
        sessionIds: [current],
      });
      const session = items[0];
      if (session && sessionIdRef.current === current) {
        setInfo(toSessionInfo(session));
      }
    } catch (error_) {
      console.warn("[chat] refreshing the chat's title failed", error_);
    }
  }, [client]);

  /** Loads the page before the oldest shown message; resolves with that message's id (to keep it in view). */
  const loadOlder = useCallback(async (): Promise<string | null> => {
    const current = sessionIdRef.current;
    const cursor = cursorRef.current;
    if (!current || !cursor || loadingOlder) {
      return null;
    }
    const anchorId = messagesRef.current[0]?.id ?? null;
    setLoadingOlder(true);
    try {
      const page = await fetchOlder(client, current, cursor);
      if (sessionIdRef.current === current && cursorRef.current === cursor) {
        cursorRef.current = page.cursor;
        setHasOlder(page.cursor !== null);
        setMessages((list) => prependPage(list, page.messages));
      }
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Couldn't load earlier messages.");
    }
    setLoadingOlder(false);
    return anchorId;
  }, [client, loadingOlder, setMessages]);

  useEffect(() => {
    // Snapshots heal missed stream updates, but a missed `completed` does not: resync on every (re)connect.
    const offStatus = client.onStatus((next) => {
      if (next === "online") {
        void restore();
      }
    });
    const offEvents = client.onEvent((name, payload) => {
      // The server names a new chat while its first turn is still running.
      if (name === "sessions.updated") {
        if (sessionIdRef.current && payload?.sessionIds?.includes(sessionIdRef.current)) {
          void refreshInfo();
        }
        return;
      }
      if (!payload || payload.sessionId !== sessionIdRef.current) {
        return;
      }
      if (name === "sessions.status.changed") {
        setRunState({ sessionId: payload.sessionId, running: isRunningStatus(payload.status) });
      } else if (name === "chat.stream.updated") {
        const parts = blocksToParts((payload.blocks ?? []) as Array<ServerBlock>, true);
        setMessages((current) =>
          upsertAssistant(current, payload.messageId, (message) => {
            const merged = applySnapshot(message.parts, parts);
            return { ...message, parts: merged, text: replyText(merged), state: "streaming" };
          }),
        );
      } else if (name === "chat.stream.completed" || name === "chat.stream.failed") {
        // The stored message is the final word on text, prompt states and errors.
        void restore();
      }
    });
    if (client.getStatus() === "online") {
      void restore();
    }
    return () => {
      offStatus();
      offEvents();
    };
  }, [client, refreshInfo, restore, setMessages]);

  // A turn is still open while it streams or while it waits on one of the user's prompts.
  const serverRunning = runState !== null && runState.sessionId === sessionId && runState.running;
  const busy =
    sending ||
    serverRunning ||
    messages.some((message) => message.state === "streaming") ||
    pendingInteractions(messages).length > 0;

  const send = useCallback(
    async (text: string, files: Array<OutgoingFile> = []) => {
      const trimmed = text.trim();
      if ((!trimmed && files.length === 0) || busy) {
        return;
      }
      setError(null);
      setSending(true);
      const localId = `local-${Date.now()}`;
      setMessages((current) => [
        ...current,
        {
          id: localId,
          role: "user",
          text: attachmentNote(trimmed, files.length),
          parts: [],
          state: "done",
          createdAt: Date.now(),
        },
      ]);
      try {
        const turn = await startTurn(client, sessionIdRef.current, trimmed, options, files, draft?.sessionId ?? null);
        if (sessionIdRef.current !== turn.sessionId) {
          sessionIdRef.current = turn.sessionId;
          setSessionId(turn.sessionId);
        }
        const { messageId } = turn;
        if (turn.queued) {
          // The server was still busy (our view lagged): it queued the message, which now
          // shows in the queue list, so drop the optimistic bubble to avoid showing it twice.
          setMessages((current) => current.filter((message) => message.id !== localId));
        } else if (messageId) {
          setMessages((current) => upsertAssistant(current, messageId, (message) => message));
        }
      } catch (error_) {
        setError(error_ instanceof Error ? error_.message : "Something went wrong.");
      }
      setSending(false);
    },
    [busy, client, draft, options, setMessages],
  );

  const stop = useCallback(async () => {
    const current = sessionIdRef.current;
    if (!current) {
      return;
    }
    try {
      await client.route("chat.stopStream", { sessionId: current });
    } catch {
      // The turn may already have ended.
    }
    void restore();
  }, [client, restore]);

  const respond = useCallback(
    async (messageId: string, interaction: Interaction, response: InteractionResponse) => {
      const current = sessionIdRef.current;
      if (!current) {
        return;
      }
      setMessages((list) => markInteraction(list, messageId, interaction.toolCallId));
      try {
        await client.route("chat.respondToolInteraction", {
          sessionId: current,
          messageId,
          toolCallId: interaction.toolCallId,
          response,
        });
      } catch (error_) {
        setError(error_ instanceof Error ? error_.message : "Couldn't send your answer.");
        void restore();
      }
    },
    [client, restore, setMessages],
  );

  /**
   * Redirects the running turn with a new message (`chat.steerActiveTurn`). A pending permission
   * prompt is declined first: Argos agents take the message into the running turn once the
   * denial lands; ACP agents interrupt the turn and start a new one with it. Resolves false on failure.
   */
  const redirect = useCallback(
    async (text: string): Promise<boolean> => {
      const current = sessionIdRef.current;
      const trimmed = text.trim();
      if (!current || !trimmed) {
        return false;
      }
      setError(null);
      setMessages((list) => [
        ...list,
        { id: `local-${Date.now()}`, role: "user", text: trimmed, parts: [], state: "done", createdAt: Date.now() },
      ]);
      try {
        for (const { messageId, interaction } of pendingInteractions(messagesRef.current)) {
          if (interaction.kind === "permission") {
            setMessages((list) => markInteraction(list, messageId, interaction.toolCallId));
            await client.route("chat.respondToolInteraction", {
              sessionId: current,
              messageId,
              toolCallId: interaction.toolCallId,
              response: { kind: "permission", granted: false },
            });
          }
        }
        await client.route("chat.steerActiveTurn", { sessionId: current, content: trimmed });
        return true;
      } catch (error_) {
        setError(error_ instanceof Error ? error_.message : "Couldn't send that to the agent.");
        void restore();
        return false;
      }
    },
    [client, restore, setMessages],
  );

  /**
   * Runs a turn again from `messageId` (a user message, or an answer: then the question before
   * it), with `text` replacing the user message when given. The server drops that turn and
   * everything after it, so the list is cut there right away.
   */
  const rerun = useCallback(
    async (messageId: string, text?: string): Promise<boolean> => {
      const current = sessionIdRef.current;
      const list = messagesRef.current;
      const index = list.findIndex((message) => message.id === messageId);
      if (!current || index === -1) {
        return false;
      }
      const userIndex = list.findLastIndex((message, position) => position <= index && message.role === "user");
      const source = list[userIndex];
      if (!source) {
        return false;
      }
      setError(null);
      setMessages((messages) => [
        ...messages.slice(0, userIndex),
        { ...source, id: `local-${Date.now()}`, text: text?.trim() || source.text, createdAt: Date.now() },
      ]);
      try {
        await (text === undefined
          ? retryTurn(client, current, source.id)
          : editAndResend(client, current, source.id, text));
        return true;
      } catch (error_) {
        setError(error_ instanceof Error ? error_.message : "Couldn't run that again.");
        void restore();
        return false;
      }
    },
    [client, restore, setMessages],
  );

  return {
    sessionId,
    // What the chips read: the open chat, or the draft of a new ACP chat (null for a new Argos chat).
    chatSessionId: sessionId ?? draft?.sessionId ?? null,
    info,
    messages,
    status,
    error,
    busy,
    sending,
    send,
    redirect,
    rerun,
    restore,
    stop,
    respond,
    hasOlder,
    loadingOlder,
    loadOlder,
  };
}
