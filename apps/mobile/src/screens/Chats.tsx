import { useEffect, useMemo, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { createListDataSource, List, Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import type { ConnectionStatus } from "../lib/argos";
import { useServer } from "../lib/server";
import { useConversations } from "../lib/useConversations";
import type { Conversation } from "../lib/useConversations";
import { Button, Pressable } from "../ui/Pressable";
import { colors, radius, space } from "../ui/theme";
import type { ScreenNavigation } from "./routes";

type Rows = { chat: Conversation; more: { loading: boolean } };

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  online: "Connected",
  connecting: "Connecting…",
  offline: "Reconnecting…",
  revoked: "Signed out",
};

export function ChatsScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<ScreenNavigation<"Chats">>();
  const { client, connection, agents, onDisconnect } = useServer();
  const { conversations, loaded, error, hasMore, status, loadMore } = useConversations(client);
  const [menuOpen, setMenuOpen] = useState(false);

  const agentNames = useMemo(() => new Map(agents.map((agent) => [agent.id, agent.name])), [agents]);
  const dataSource = useMemo(
    () => createListDataSource<Rows>({ isContentEqualByType: { chat: (a, b) => a.data === b.data } }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    dataSource.replaceData([
      ...conversations.map((chat) => ({ key: chat.id, type: "chat" as const, data: chat })),
      ...(hasMore ? [{ key: "more", type: "more" as const, data: { loading: false } }] : []),
    ]);
  }, [dataSource, conversations, hasMore]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      chat: ({ item }) => (
        <ChatRow
          chat={item.data}
          agentName={agentNames.get(item.data.agentId) ?? item.data.agentId}
          onOpen={() =>
            navigation.push("Chat", {
              sessionId: item.data.id,
              title: item.data.title,
              agentName: agentNames.get(item.data.agentId),
            })
          }
        />
      ),
      more: () => (
        <Pressable onPress={() => void loadMore()} layout={{ padding: space.lg, alignItems: "center" }}>
          <Text fontSize={15} color={colors.textMuted}>
            Load older chats
          </Text>
        </Pressable>
      ),
    }),
    [agentNames, navigation, loadMore],
  );

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <View
        layout={{
          paddingTop: insets.top + space.sm,
          paddingHorizontal: space.lg,
          paddingBottom: space.md,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Pressable onPress={() => setMenuOpen((open) => !open)} layout={{ flexShrink: 1 }}>
          <Text fontSize={28} fontWeight="bold" color={colors.text}>
            Chats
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
          onPress={() => navigation.push("Chat", { sessionId: null })}
          layout={{ width: 104, alignItems: "center", paddingVertical: space.sm, flexShrink: 0 }}
          style={{ cornerRadius: radius.pill, background: colors.accent }}
        >
          <Text fontSize={14} fontWeight="semibold" color={colors.accentText} numberOfLines={1}>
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

      {loaded && conversations.length === 0 ? (
        <View layout={{ flex: 1, justifyContent: "center", alignItems: "center", padding: space.xl, gap: space.md }}>
          <Text fontSize={20} fontWeight="semibold" color={colors.text}>
            No chats yet
          </Text>
          <Text fontSize={15} lineHeight={22} color={colors.textMuted} textAlign="center">
            Start one here, or keep going with a chat from Argos on your computer: it shows up in this list.
          </Text>
        </View>
      ) : (
        <List
          dataSource={dataSource}
          renderers={renderers}
          contentPadding={{ bottom: insets.bottom + space.lg }}
          layout={{ flex: 1 }}
        />
      )}
    </View>
  );
}

function ChatRow({ chat, agentName, onOpen }: { chat: Conversation; agentName: string; onOpen: () => void }) {
  const badge =
    chat.status === "blocked"
      ? { label: "Needs you", color: colors.accent }
      : chat.status === "generating"
        ? { label: "Working…", color: colors.online }
        : chat.status === "error"
          ? { label: "Error", color: colors.danger }
          : null;
  return (
    <Pressable onPress={onOpen} layout={{ paddingHorizontal: space.lg, paddingVertical: space.md, gap: 4 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
        <Text fontSize={16} fontWeight="medium" color={colors.text} numberOfLines={1} layout={{ flexShrink: 1 }}>
          {chat.title.trim() || "Untitled chat"}
        </Text>
        {badge ? (
          <Text fontSize={12} fontWeight="semibold" color={badge.color} layout={{ flexShrink: 0 }}>
            {badge.label}
          </Text>
        ) : null}
      </View>
      <Text fontSize={13} color={colors.textMuted} numberOfLines={1}>
        {[agentName, projectName(chat.projectDir), relativeTime(chat.updatedAt)].filter(Boolean).join(" · ")}
      </Text>
    </Pressable>
  );
}

function projectName(projectDir: string | null): string {
  if (!projectDir) {
    return "";
  }
  const parts = projectDir.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? "";
}

export function relativeTime(timestamp: number): string {
  const minutes = Math.round((Date.now() - timestamp) / 60_000);
  if (minutes < 1) {
    return "now";
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  const days = Math.round(hours / 24);
  if (days < 7) {
    return `${days}d`;
  }
  return new Date(timestamp).toLocaleDateString();
}
