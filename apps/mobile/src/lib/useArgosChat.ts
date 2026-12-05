import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { resolveModel } from "./agents";
import type { AgentSummary } from "./agents";
import { ArgosError } from "./argos";
import type { ArgosClient } from "./argos";
import { blocksToParts, parseStoredMessage, pendingInteractions, replyText } from "./chatModel";
import type { ChatMessage, Interaction, ServerBlock, StoredMessage } from "./chatModel";

export const CHAT_EVENTS = ["chat.stream.updated", "chat.stream.completed", "chat.stream.failed", "sessions.updated"];

export type NewChatOptions = {
  agent: AgentSummary | null;
  /** Manual approval: the agent asks before every change (Argos agents only). */
  askBeforeChanges: boolean;
};

export type InteractionResponse =
  | { kind: "permission"; granted: boolean }
  | { kind: "question_option"; optionLabel: string };

const RESTORE_LIMIT = 100;

/** Applies `update` to the assistant message with this id, appending an empty one first if it is new. */
function upsertAssistant(
  messages: Array<ChatMessage>,
  messageId: string,
  update: (message: ChatMessage) => ChatMessage,
): Array<ChatMessage> {
  const index = messages.findIndex((message) => message.id === messageId);
  if (index === -1) {
    const fresh: ChatMessage = { id: messageId, role: "assistant", text: "", parts: [], state: "streaming" };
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
 * Sends one user turn, creating the chat session first when there is none. The session is created
 * without a message so the stream subscription is in place before the first turn starts.
 */
async function startTurn(
  client: ArgosClient,
  sessionId: string | null,
  text: string,
  options: NewChatOptions,
): Promise<{ sessionId: string; messageId: string | null }> {
  let activeSessionId = sessionId;
  if (!activeSessionId) {
    const model = await resolveModel(client, options.agent);
    const isArgosAgent = options.agent?.type !== "acp";
    const { session } = await client.route<{ session: { id: string } }>("sessions.create", {
      agentId: options.agent?.id ?? "argos",
      message: "",
      providerId: model.providerId,
      modelId: model.modelId,
      ...(isArgosAgent && options.askBeforeChanges ? { manualApproval: true } : {}),
    });
    activeSessionId = session.id;
  }
  const result = await client.route<{ accepted: boolean; messageId: string | null }>("chat.sendMessage", {
    sessionId: activeSessionId,
    content: text,
  });
  if (!result.accepted) {
    throw new ArgosError("not_accepted", "Argos is busy with another reply. Try again shortly.");
  }
  return { sessionId: activeSessionId, messageId: result.messageId };
}

async function fetchHistory(client: ArgosClient, sessionId: string): Promise<Array<ChatMessage> | null> {
  const result = await client.route<{ session: { status?: string } | null; messages: Array<StoredMessage> }>(
    "sessions.restore",
    { sessionId, limit: RESTORE_LIMIT },
  );
  if (!result.session) {
    return null;
  }
  const waiting = result.session.status === "generating" || result.session.status === "blocked";
  return result.messages
    .map((record) => parseStoredMessage(record, waiting))
    .filter((message) => message.role === "user" || message.parts.length > 0 || message.state === "streaming");
}

export function useArgosChat(client: ArgosClient, initialSessionId: string | null, options: NewChatOptions) {
  const [messages, setMessages] = useState<Array<ChatMessage>>([]);
  const [sessionId, setSessionId] = useState<string | null>(initialSessionId);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const status = useSyncExternalStore(client.subscribeStatus, client.getStatus);
  const sessionIdRef = useRef(initialSessionId);

  const restore = useCallback(async () => {
    const current = sessionIdRef.current;
    if (!current) {
      return;
    }
    try {
      const history = await fetchHistory(client, current);
      if (history) {
        setMessages(history);
      }
    } catch (error_) {
      if (error_ instanceof ArgosError && error_.code !== "endpoint_unreachable") {
        setError(error_.message);
      }
    }
  }, [client]);

  useEffect(() => {
    // Snapshots heal missed stream updates, but a missed `completed` does not: resync on every (re)connect.
    const offStatus = client.onStatus((next) => {
      if (next === "online") {
        void restore();
      }
    });
    const offEvents = client.onEvent((name, payload) => {
      if (!payload || payload.sessionId !== sessionIdRef.current) {
        return;
      }
      if (name === "chat.stream.updated") {
        const parts = blocksToParts((payload.blocks ?? []) as Array<ServerBlock>, true);
        setMessages((current) =>
          upsertAssistant(current, payload.messageId, (message) => ({
            ...message,
            parts,
            text: replyText(parts),
            state: "streaming",
          })),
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
  }, [client, restore]);

  // A turn is still open while it streams or while it waits on one of the user's prompts.
  const busy =
    sending || messages.some((message) => message.state === "streaming") || pendingInteractions(messages).length > 0;

  const send = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || busy) {
        return;
      }
      setError(null);
      setSending(true);
      setMessages((current) => [
        ...current,
        { id: `local-${Date.now()}`, role: "user", text: trimmed, parts: [], state: "done" },
      ]);
      try {
        const turn = await startTurn(client, sessionIdRef.current, trimmed, options);
        if (sessionIdRef.current !== turn.sessionId) {
          sessionIdRef.current = turn.sessionId;
          setSessionId(turn.sessionId);
        }
        const { messageId } = turn;
        if (messageId) {
          setMessages((current) => upsertAssistant(current, messageId, (message) => message));
        }
      } catch (error_) {
        setError(error_ instanceof Error ? error_.message : "Something went wrong.");
      }
      setSending(false);
    },
    [busy, client, options],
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
    [client, restore],
  );

  return { sessionId, messages, status, error, busy, send, stop, respond };
}
