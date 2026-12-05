import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import {
  createListDataSource,
  List,
  Text,
  TextInput,
  View,
  useKeyboardInset,
  useSafeAreaInsets,
} from "nitro-ui-renderer";
import type { ListRenderers, TextInputRef } from "nitro-ui-renderer";
import { DEFAULT_AGENT_ID } from "../lib/agents";
import type { AgentSummary } from "../lib/agents";
import type { ChatMessage, Interaction } from "../lib/chatModel";
import { useServer } from "../lib/server";
import { useArgosChat } from "../lib/useArgosChat";
import type { InteractionResponse, NewChatOptions } from "../lib/useArgosChat";
import { InteractionCard } from "../ui/InteractionCard";
import { Markdown } from "../ui/Markdown";
import { Pressable } from "../ui/Pressable";
import { colors, radius, space } from "../ui/theme";
import type { Routes, ScreenNavigation } from "./routes";

type Rows = { message: ChatMessage };

const SUGGESTIONS = ["What can you do?", "Summarize what I worked on today", "Draft a short status update"];

export function ChatScreen() {
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const navigation = useNavigation<ScreenNavigation<"Chat">>();
  const route = useRoute<{ key: string; name: "Chat"; params: Routes["Chat"] }>();
  const { client, agents } = useServer();

  // New-chat choices; fixed once the first message creates the session.
  const [agentId, setAgentId] = useState(DEFAULT_AGENT_ID);
  const [askBeforeChanges, setAskBeforeChanges] = useState(false);
  const agent = agents.find((candidate) => candidate.id === agentId) ?? null;
  const options = useMemo<NewChatOptions>(() => ({ agent, askBeforeChanges }), [agent, askBeforeChanges]);

  const { sessionId, messages, error, busy, send, stop, respond } = useArgosChat(
    client,
    route.params.sessionId,
    options,
  );
  const [draft, setDraft] = useState("");
  const inputRef = useRef<TextInputRef>(null);
  const isNew = sessionId === null && messages.length === 0;

  const dataSource = useMemo(
    () => createListDataSource<Rows>({ isContentEqualByType: { message: (a, b) => a.data === b.data } }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    dataSource.replaceData(messages.map((message) => ({ key: message.id, type: "message" as const, data: message })));
  }, [dataSource, messages]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      message: ({ item }) => (
        <MessageRow
          message={item.data}
          onRespond={(interaction, response) => void respond(item.data.id, interaction, response)}
        />
      ),
    }),
    [respond],
  );
  const last = messages.at(-1);

  function submit(text: string) {
    if (!text.trim() || busy) {
      return;
    }
    inputRef.current?.setText("");
    setDraft("");
    void send(text);
  }

  const title = route.params.title?.trim() || "New chat";
  const subtitle = route.params.agentName ?? (isNew ? null : (agent?.name ?? null));

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <View
        layout={{
          paddingTop: insets.top + space.sm,
          paddingHorizontal: space.sm,
          paddingBottom: space.md,
          flexDirection: "row",
          alignItems: "center",
          gap: space.xs,
        }}
        style={{ background: colors.background }}
      >
        <Pressable
          onPress={() => navigation.goBack()}
          layout={{ width: 44, height: 44, justifyContent: "center", alignItems: "center" }}
        >
          <Text fontSize={26} color={colors.text}>
            ‹
          </Text>
        </Pressable>
        <View layout={{ flex: 1 }}>
          <Text fontSize={18} fontWeight="semibold" color={colors.text} numberOfLines={1}>
            {title}
          </Text>
          {subtitle ? (
            <Text fontSize={13} color={colors.textMuted} numberOfLines={1}>
              {subtitle}
            </Text>
          ) : null}
        </View>
      </View>

      {isNew ? (
        <NewChatPanel
          agents={agents}
          agentId={agentId}
          onSelectAgent={setAgentId}
          askBeforeChanges={askBeforeChanges}
          onToggleAsk={() => setAskBeforeChanges((value) => !value)}
          onPick={submit}
        />
      ) : (
        <List
          dataSource={dataSource}
          renderers={renderers}
          anchorItem={last ? { type: "message", key: last.id, alignment: 1 } : undefined}
          contentPadding={{ top: space.sm, bottom: space.lg }}
          layout={{ flex: 1 }}
        />
      )}

      {error ? (
        <Text
          fontSize={14}
          lineHeight={20}
          color={colors.danger}
          layout={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}
        >
          {error}
        </Text>
      ) : null}

      <View
        layout={{
          flexDirection: "row",
          alignItems: "flex-end",
          gap: space.sm,
          paddingHorizontal: space.md,
          paddingTop: space.sm,
          paddingBottom: insets.bottom + keyboardInset + space.sm,
        }}
      >
        <View
          layout={{ flex: 1, height: 50, paddingHorizontal: space.md, justifyContent: "center", borderWidth: 1 }}
          style={{ cornerRadius: radius.lg, background: colors.inputField, borderColor: colors.inputField }}
        >
          <TextInput
            ref={inputRef}
            multiline
            defaultValue=""
            placeholder={agent && isNew ? `Message ${agent.name}` : "Message"}
            onTextChanged={(change) => setDraft(change.text)}
            layout={{ height: 48 }}
          />
        </View>
        <Pressable
          onPress={() => (busy ? void stop() : submit(draft))}
          layout={{ width: 46, height: 46, justifyContent: "center", alignItems: "center" }}
          style={{ cornerRadius: 23, background: busy || draft.trim() ? colors.accent : colors.surfaceRaised }}
        >
          <Text fontSize={18} fontWeight="bold" color={busy || draft.trim() ? colors.accentText : colors.textFaint}>
            {busy ? "■" : "↑"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function NewChatPanel({
  agents,
  agentId,
  onSelectAgent,
  askBeforeChanges,
  onToggleAsk,
  onPick,
}: {
  agents: Array<AgentSummary>;
  agentId: string;
  onSelectAgent: (id: string) => void;
  askBeforeChanges: boolean;
  onToggleAsk: () => void;
  onPick: (text: string) => void;
}) {
  const selected = agents.find((agent) => agent.id === agentId);
  return (
    <View
      layout={{
        flex: 1,
        justifyContent: "flex-end",
        paddingHorizontal: space.lg,
        paddingBottom: space.lg,
        gap: space.lg,
      }}
    >
      <View layout={{ gap: space.sm }}>
        <Text fontSize={13} fontWeight="medium" color={colors.textMuted}>
          Agent
        </Text>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
          {agents.map((agent) => {
            const active = agent.id === agentId;
            return (
              <Pressable
                key={agent.id}
                onPress={() => onSelectAgent(agent.id)}
                layout={{ paddingHorizontal: space.md, paddingVertical: space.sm, borderWidth: 1 }}
                style={{
                  cornerRadius: radius.pill,
                  background: active ? colors.accent : colors.surface,
                  borderColor: active ? colors.accent : colors.border,
                }}
              >
                <Text
                  fontSize={14}
                  fontWeight={active ? "semibold" : "regular"}
                  color={active ? colors.accentText : colors.text}
                >
                  {agent.name}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {selected?.description ? (
          <Text fontSize={13} lineHeight={18} color={colors.textFaint} numberOfLines={2}>
            {selected.description}
          </Text>
        ) : null}
      </View>

      {selected?.type !== "acp" ? (
        <Pressable
          onPress={onToggleAsk}
          layout={{ flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.xs }}
        >
          <View
            layout={{ width: 44, height: 26, padding: 3, alignItems: askBeforeChanges ? "flex-end" : "flex-start" }}
            style={{ cornerRadius: 13, background: askBeforeChanges ? colors.accent : colors.surfaceRaised }}
          >
            <View layout={{ width: 20, height: 20 }} style={{ cornerRadius: 10, background: colors.text }} />
          </View>
          <View layout={{ flex: 1 }}>
            <Text fontSize={15} color={colors.text}>
              Ask before changes
            </Text>
            <Text fontSize={13} color={colors.textFaint}>
              Approve each file edit and command from here
            </Text>
          </View>
        </Pressable>
      ) : null}

      <View layout={{ gap: space.sm }}>
        {SUGGESTIONS.map((suggestion) => (
          <Pressable
            key={suggestion}
            onPress={() => onPick(suggestion)}
            layout={{ paddingHorizontal: space.lg, paddingVertical: space.md }}
            style={{ cornerRadius: radius.md, background: colors.surface }}
          >
            <Text fontSize={15} color={colors.textMuted}>
              {suggestion}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function MessageRow({
  message,
  onRespond,
}: {
  message: ChatMessage;
  onRespond: (interaction: Interaction, response: InteractionResponse) => void;
}) {
  if (message.role === "user") {
    return (
      <View layout={{ paddingHorizontal: space.lg, paddingVertical: space.xs, alignItems: "flex-end" }}>
        <View
          layout={{ maxWidth: "85%", paddingHorizontal: space.lg, paddingVertical: space.md }}
          style={{ cornerRadius: radius.lg, background: colors.userBubble }}
        >
          <Text fontSize={16} lineHeight={23} color={colors.text}>
            {message.text}
          </Text>
        </View>
      </View>
    );
  }

  const waiting = message.state === "streaming" && message.parts.length === 0;
  return (
    <View layout={{ paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.md }}>
      {waiting ? (
        <Text fontSize={13} color={colors.textFaint}>
          Thinking…
        </Text>
      ) : null}
      {message.parts.map((part, index) => {
        switch (part.kind) {
          case "markdown":
            return <Markdown key={index} text={part.text} />;
          case "activity":
            return (
              <Text key={index} fontSize={13} color={colors.textFaint}>
                {part.text}
              </Text>
            );
          case "interaction":
            return (
              <InteractionCard
                key={part.interaction.toolCallId}
                interaction={part.interaction}
                onRespond={(response) => onRespond(part.interaction, response)}
              />
            );
          case "error":
            return (
              <Text key={index} fontSize={15} lineHeight={22} color={colors.danger}>
                {part.text}
              </Text>
            );
        }
      })}
    </View>
  );
}
