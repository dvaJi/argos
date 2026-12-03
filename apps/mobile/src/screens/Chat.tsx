import { useEffect, useMemo, useRef, useState } from "react";
import {
  createListDataSource,
  List,
  Text,
  TextInput,
  View,
  useKeyboardInset,
  useSafeAreaInsets,
  type ListRenderers,
  type TextInputRef,
} from "nitro-ui-renderer";
import type { ArgosClient, ConnectionStatus } from "../lib/argos";
import type { StoredConnection } from "../lib/storage";
import { useArgosChat, type ChatMessage } from "../lib/useArgosChat";
import { Button, Pressable } from "../ui/Pressable";
import { colors, radius, space } from "../ui/theme";

type Props = {
  client: ArgosClient;
  connection: StoredConnection;
  onDisconnect: () => void;
  onRevoked: () => void;
};

type Rows = { message: ChatMessage };

const SUGGESTIONS = ["What can you do?", "Summarize what I worked on today", "Draft a short status update"];

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  online: "Connected",
  connecting: "Connecting…",
  offline: "Reconnecting…",
  revoked: "Signed out",
};

export function Chat({ client, connection, onDisconnect, onRevoked }: Props) {
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const { messages, status, error, busy, send, stop, newChat } = useArgosChat(client);
  const [menuOpen, setMenuOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<TextInputRef>(null);

  useEffect(() => {
    if (status === "revoked") onRevoked();
  }, [status, onRevoked]);

  const dataSource = useMemo(() => createListDataSource<Rows>(), []);
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    dataSource.replaceData(messages.map((message) => ({ key: message.id, type: "message" as const, data: message })));
  }, [dataSource, messages]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({ message: ({ item }) => <MessageRow message={item.data} /> }),
    [],
  );
  const last = messages[messages.length - 1];

  function submit(text: string) {
    if (!text.trim() || busy) return;
    inputRef.current?.setText("");
    setDraft("");
    void send(text);
  }

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      {/* Header */}
      <View
        layout={{
          paddingTop: insets.top + space.sm,
          paddingHorizontal: space.lg,
          paddingBottom: space.md,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
        style={{ background: colors.background }}
      >
        <Pressable onPress={() => setMenuOpen((open) => !open)} layout={{ flexShrink: 1 }}>
          <Text fontSize={22} fontWeight="bold" color={colors.text}>
            Argos
          </Text>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 }}>
            <View
              layout={{ width: 7, height: 7 }}
              style={{ cornerRadius: 4, background: status === "online" ? colors.online : colors.offline }}
            />
            <Text fontSize={13} color={colors.textMuted} numberOfLines={1}>
              {`${connection.serverName} · ${STATUS_LABEL[status]}`}
            </Text>
          </View>
        </Pressable>
        <Pressable
          onPress={() => {
            setMenuOpen(false);
            newChat();
          }}
          layout={{ width: 104, alignItems: "center", paddingVertical: space.sm, flexShrink: 0 }}
          style={{ cornerRadius: radius.pill, background: colors.surfaceRaised }}
        >
          <Text fontSize={14} fontWeight="medium" color={colors.text} numberOfLines={1}>
            New chat
          </Text>
        </Pressable>
      </View>

      {menuOpen ? (
        <View
          layout={{ marginHorizontal: space.lg, marginBottom: space.md, padding: space.lg, gap: space.sm }}
          style={{ cornerRadius: radius.md, background: colors.surface }}
        >
          <Text fontSize={14} color={colors.textMuted}>
            {connection.origin}
          </Text>
          <Text fontSize={13} color={colors.textFaint}>
            {`Paired ${new Date(connection.pairedAt).toLocaleDateString()}`}
          </Text>
          <Button label="Disconnect this phone" variant="quiet" onPress={onDisconnect} />
        </View>
      ) : null}

      {/* Conversation */}
      {messages.length === 0 ? (
        <EmptyState onPick={submit} />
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

      {/* Composer */}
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
            placeholder="Message Argos"
            onTextChanged={(change) => setDraft(change.text)}
            layout={{ height: 48 }}
          />
        </View>
        <Pressable
          onPress={() => (busy ? void stop() : submit(draft))}
          layout={{ width: 46, height: 46, justifyContent: "center", alignItems: "center" }}
          style={{
            cornerRadius: 23,
            background: busy || draft.trim() ? colors.accent : colors.surfaceRaised,
          }}
        >
          <Text fontSize={18} fontWeight="bold" color={busy || draft.trim() ? colors.accentText : colors.textFaint}>
            {busy ? "■" : "↑"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function MessageRow({ message }: { message: ChatMessage }) {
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

  const waiting = message.state === "streaming" && !message.text;
  return (
    <View layout={{ paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.xs }}>
      {message.activity || waiting ? (
        <Text fontSize={13} color={colors.textFaint}>
          {message.activity ?? "Thinking…"}
        </Text>
      ) : null}
      {message.text ? (
        <Text fontSize={16} lineHeight={24} color={message.state === "error" ? colors.danger : colors.text}>
          {toPlainText(message.text)}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * NitroUI Text has no inline styling yet, so strip the markdown markers that read
 * as noise (emphasis, inline code, headings) and keep the structure that reads fine as text.
 */
function toPlainText(markdown: string): string {
  return markdown
    .replace(/```[a-z]*\n?/gi, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\|?\s*:?-{3,}.*$/gm, "")
    .replace(/\n{3,}/g, "\n\n");
}

function EmptyState({ onPick }: { onPick: (text: string) => void }) {
  return (
    <View
      layout={{
        flex: 1,
        justifyContent: "flex-end",
        paddingHorizontal: space.lg,
        paddingBottom: space.lg,
        gap: space.sm,
      }}
    >
      <Text fontSize={26} fontWeight="semibold" color={colors.text} layout={{ marginBottom: space.sm }}>
        What should we work on?
      </Text>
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
  );
}
