import { useCallback, useEffect, useRef, useState } from "react";
import { ArgosError, type ArgosClient, type ConnectionStatus } from "./argos";
import { loadChatSessionId, saveChatSessionId } from "./storage";

const AGENT_ID = "argos";
export const CHAT_EVENTS = ["chat.stream.updated", "chat.stream.completed", "chat.stream.failed"];

export type ChatBlock = {
  type: string;
  content?: string;
  status?: string;
  tool_call?: { name?: string };
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** Assistant-only: the most recent tool the agent called, for a compact activity line. */
  activity: string | null;
  state: "streaming" | "done" | "error";
};

type ModelRef = { providerId: string; modelId: string };

function summarizeBlocks(blocks: ChatBlock[]): { text: string; activity: string | null; error: string | null } {
  let text = "";
  let activity: string | null = null;
  let error: string | null = null;
  for (const block of blocks) {
    if (block.type === "content" && block.content) text += block.content;
    else if (block.type === "tool_call")
      activity = block.tool_call?.name ? `Used ${block.tool_call.name}` : "Used a tool";
    else if (block.type === "reasoning_content" && block.status === "loading") activity = "Thinking…";
    else if (block.type === "error" && block.content) error = block.content;
  }
  return { text, activity, error };
}

function parseStoredMessage(record: { id: string; role: string; content: string; status: string }): ChatMessage {
  if (record.role === "user") {
    let text = record.content;
    try {
      const parsed = JSON.parse(record.content);
      if (parsed && typeof parsed.text === "string") text = parsed.text;
    } catch {
      // plain-text content
    }
    return { id: record.id, role: "user", text, activity: null, state: "done" };
  }
  let blocks: ChatBlock[] = [];
  try {
    blocks = JSON.parse(record.content);
  } catch {
    blocks = [{ type: "content", content: record.content }];
  }
  const summary = summarizeBlocks(blocks);
  return {
    id: record.id,
    role: "assistant",
    text: summary.text || summary.error || "",
    activity: null,
    state: record.status === "error" || (summary.error && !summary.text) ? "error" : "done",
  };
}

/** The model a new chat uses: the server's preferred/default model, else its first enabled chat model. */
async function resolveModel(client: ArgosClient): Promise<ModelRef> {
  const config = await client.route<{ values: { preferredModel?: ModelRef; defaultModel?: ModelRef } }>(
    "config.getEntries",
    { keys: ["preferredModel", "defaultModel"] },
  );
  const configured = config.values.preferredModel ?? config.values.defaultModel;
  if (configured?.providerId && configured.modelId) return configured;

  const { providers } = await client.route<{ providers: { id: string; enable?: boolean }[] }>(
    "providers.listSummaries",
  );
  for (const provider of providers.filter((candidate) => candidate.enable)) {
    const { models } = await client.route<{ models: { id: string; enabled?: boolean; type?: string }[] }>(
      "models.listRuntime",
      { providerId: provider.id },
    );
    const model = models.find(
      (candidate) => candidate.enabled !== false && (!candidate.type || candidate.type === "chat"),
    );
    if (model) return { providerId: provider.id, modelId: model.id };
  }
  throw new ArgosError("no_model", "Your Argos server has no model set up yet. Add a provider in Argos settings.");
}

/** Applies `update` to the assistant message with this id, appending an empty one first if it is new. */
function upsertAssistant(
  messages: ChatMessage[],
  messageId: string,
  update: (message: ChatMessage) => ChatMessage,
): ChatMessage[] {
  const index = messages.findIndex((message) => message.id === messageId);
  if (index === -1) {
    const fresh: ChatMessage = { id: messageId, role: "assistant", text: "", activity: null, state: "streaming" };
    return [...messages, update(fresh)];
  }
  const next = messages.slice();
  next[index] = update(messages[index]);
  return next;
}

/**
 * Sends one user turn, creating the chat session first when there is none.
 * The session is created without a message so the stream subscription is in
 * place before the first turn starts.
 */
async function startTurn(
  client: ArgosClient,
  sessionId: string | null,
  text: string,
): Promise<{ sessionId: string; messageId: string | null }> {
  let activeSessionId = sessionId;
  if (!activeSessionId) {
    const model = await resolveModel(client);
    const { session } = await client.route<{ session: { id: string } }>("sessions.create", {
      agentId: AGENT_ID,
      message: "",
      providerId: model.providerId,
      modelId: model.modelId,
    });
    activeSessionId = session.id;
  }
  const result = await client.route<{ accepted: boolean; messageId: string | null }>("chat.sendMessage", {
    sessionId: activeSessionId,
    content: text,
  });
  if (!result.accepted) throw new ArgosError("not_accepted", "Argos is busy with another reply. Try again shortly.");
  return { sessionId: activeSessionId, messageId: result.messageId };
}

export function useArgosChat(client: ArgosClient) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState<ConnectionStatus>(client.status);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sessionIdRef = useRef<string | null>(loadChatSessionId());

  const restore = useCallback(async () => {
    const sessionId = sessionIdRef.current;
    if (!sessionId) return;
    try {
      const result = await client.route<{ session: unknown; messages: any[] }>("sessions.restore", {
        sessionId,
        limit: 100,
      });
      if (!result.session) {
        sessionIdRef.current = null;
        saveChatSessionId(null);
        setMessages([]);
        return;
      }
      setMessages(result.messages.map(parseStoredMessage).filter((message) => message.text || message.role === "user"));
    } catch (cause) {
      if (cause instanceof ArgosError && cause.code !== "endpoint_unreachable") setError(cause.message);
    }
  }, [client]);

  useEffect(() => {
    const offStatus = client.onStatus((next) => {
      setStatus(next);
      // Snapshots heal missed stream updates; a missed `completed` does not, so resync on (re)connect.
      if (next === "online") void restore();
    });
    const offEvents = client.onEvent((name, payload) => {
      if (!payload || payload.sessionId !== sessionIdRef.current) return;
      if (name === "chat.stream.updated") {
        const summary = summarizeBlocks(payload.blocks ?? []);
        setMessages((current) =>
          upsertAssistant(current, payload.messageId, (message) => ({
            ...message,
            text: summary.text,
            activity: summary.activity,
            state: "streaming",
          })),
        );
      } else if (name === "chat.stream.completed") {
        setMessages((current) =>
          upsertAssistant(current, payload.messageId, (message) => ({ ...message, activity: null, state: "done" })),
        );
        setBusy(false);
      } else if (name === "chat.stream.failed") {
        setMessages((current) =>
          upsertAssistant(current, payload.messageId, (message) => ({
            ...message,
            text: message.text || payload.error || "The agent hit an error.",
            activity: null,
            state: "error",
          })),
        );
        setBusy(false);
      }
    });
    client.connect(CHAT_EVENTS);
    return () => {
      offStatus();
      offEvents();
      client.close();
    };
  }, [client, restore]);

  const send = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || busy) return;
      setError(null);
      setBusy(true);
      const pendingId = `local-${Date.now()}`;
      setMessages((current) => [
        ...current,
        { id: pendingId, role: "user", text: trimmed, activity: null, state: "done" },
      ]);
      try {
        const turn = await startTurn(client, sessionIdRef.current, trimmed);
        if (sessionIdRef.current !== turn.sessionId) {
          sessionIdRef.current = turn.sessionId;
          saveChatSessionId(turn.sessionId);
        }
        const { messageId } = turn;
        if (messageId) setMessages((current) => upsertAssistant(current, messageId, (message) => message));
      } catch (cause) {
        setBusy(false);
        setError(cause instanceof Error ? cause.message : "Something went wrong.");
      }
    },
    [busy, client],
  );

  const stop = useCallback(async () => {
    if (!sessionIdRef.current) return;
    try {
      await client.route("chat.stopStream", { sessionId: sessionIdRef.current });
    } catch {
      // The turn may already have ended; either way the composer is free again.
    }
    setBusy(false);
  }, [client]);

  const newChat = useCallback(() => {
    sessionIdRef.current = null;
    saveChatSessionId(null);
    setMessages([]);
    setError(null);
    setBusy(false);
  }, []);

  return { messages, status, error, busy, send, stop, newChat };
}
