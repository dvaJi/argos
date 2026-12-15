import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { listenForLinks } from "../lib/device";
import { chatFromLink } from "../lib/push";
import { ListDataSource, List, Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import { buildChatRows, sameChatRow } from "../lib/chatRows";
import type { ChatBadge, ChatRowData } from "../lib/chatRows";
import { describeConnection } from "../lib/connection";
import { pinnedFirst } from "../lib/conversations";
import { useServer } from "../lib/server";
import { useConnection, useNow } from "../lib/useConnection";
import { useConversations } from "../lib/useConversations";
import type { Conversation } from "../lib/useConversations";
import { ChatActionsSheet } from "../ui/ChatActionsSheet";
import { ConnectionBanner, TONE_COLOR } from "../ui/ConnectionBanner";
import { Icon } from "../ui/Icon";
import { Pressable } from "../ui/Pressable";
import { HeaderActions, IconButton, Pill } from "../ui/ScreenHeader";
import { colors, radius, size, space, typography } from "../ui/theme";
import type { ScreenNavigation } from "./routes";

type Rows = { chat: ChatRowData; more: { loading: boolean } };

const BADGES: Record<ChatBadge, { label: string; color: string }> = {
  attention: { label: "Needs you", color: colors.attention },
  online: { label: "Working…", color: colors.online },
  danger: { label: "Error", color: colors.danger },
};

export function ChatsScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<ScreenNavigation<"Chats">>();
  const { client, connection, agents, projects, refreshProjects } = useServer();
  const { conversations, loaded, error, hasMore, refresh, loadMore } = useConversations(client);
  const connectionInfo = useConnection(client);
  const connectionSummary = describeConnection(connectionInfo, useNow(false));
  const [refreshing, setRefreshing] = useState(false);
  const openConnection = useCallback(() => navigation.push("Connection"), [navigation]);
  // The chat whose actions sheet is open (long press on a row).
  const [actionsFor, setActionsFor] = useState<Conversation | null>(null);

  // Pull to refresh: reload the lists, and retry live updates right away if they're down.
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    client.reconnectNow();
    try {
      await Promise.all([refresh(), refreshProjects()]);
    } catch (error) {
      console.error("[chats] refresh failed", error);
    }
    setRefreshing(false);
  }, [client, refresh, refreshProjects]);
  const refreshControl = useMemo(
    () => ({ onRefresh: () => void onRefresh(), refreshing, tintColor: colors.textMuted }),
    [onRefresh, refreshing],
  );

  const agentNames = useMemo(() => new Map(agents.map((agent) => [agent.id, agent.name])), [agents]);
  // Derive displayed strings once per refresh instead of inside each bound native row.
  const rows = useMemo(
    () => buildChatRows(pinnedFirst(conversations), agentNames, projects),
    [agentNames, conversations, projects],
  );
  const dataSource = useMemo(
    () =>
      new ListDataSource<Rows>({
        isContentEqualByType: {
          chat: (a, b) => sameChatRow(a.data, b.data),
          more: (a, b) => a.data.loading === b.data.loading,
        },
      }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  // Tapping a push notification opens argos://chat/<id>; Chats is the stack's root, so it's
  // always mounted to route those links.
  useEffect(
    () =>
      listenForLinks((url) => {
        const chatId = chatFromLink(url);
        if (chatId) {
          navigation.push("Chat", { sessionId: chatId });
        }
      }),
    [navigation],
  );
  useEffect(() => {
    dataSource.replaceData([
      ...rows.map((row) => ({ key: row.chat.id, type: "chat" as const, data: row })),
      ...(hasMore ? [{ key: "more", type: "more" as const, data: { loading: false } }] : []),
    ]);
  }, [dataSource, rows, hasMore]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      chat: ({ item }) => (
        <ChatRow
          row={item.data}
          onOpen={() =>
            navigation.push("Chat", {
              sessionId: item.data.chat.id,
              title: item.data.chat.title,
              agentName: item.data.agentName,
              projectDir: item.data.chat.projectDir,
            })
          }
          onLongPress={() => setActionsFor(item.data.chat)}
        />
      ),
      more: () => (
        <Pressable onPress={() => void loadMore()} layout={{ padding: space.lg, alignItems: "center" }}>
          <Text {...typography.callout} color={colors.textMuted}>
            Load older chats
          </Text>
        </Pressable>
      ),
    }),
    [navigation, loadMore],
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
        <Pressable onPress={openConnection} layout={{ flexShrink: 1 }}>
          <Text {...typography.largeTitle} fontWeight="bold" color={colors.text} numberOfLines={1}>
            Chats
          </Text>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 }}>
            <View
              layout={{ width: size.statusDot, height: size.statusDot }}
              style={{ cornerRadius: radius.pill, background: TONE_COLOR[connectionSummary.tone] }}
            />
            <Text {...typography.footnote} color={colors.textMuted} numberOfLines={1}>
              {`${connection.serverName} · ${connectionSummary.label}`}
            </Text>
          </View>
        </Pressable>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: space.sm, flexShrink: 0 }}>
          <HeaderActions>
            <IconButton icon="search" onPress={() => navigation.push("Search")} />
            <IconButton icon="folder" onPress={() => navigation.push("Projects")} />
            <IconButton icon="settings" onPress={() => navigation.push("Settings")} />
          </HeaderActions>
          <Pill label="New chat" active onPress={() => navigation.push("Chat", { sessionId: null })} />
        </View>
      </View>

      <ConnectionBanner onOpenDetails={openConnection} />

      {error ? (
        <Text
          {...typography.subhead}
          color={colors.danger}
          layout={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}
        >
          {error}
        </Text>
      ) : null}

      {loaded && conversations.length === 0 ? (
        <View layout={{ flex: 1, justifyContent: "center", alignItems: "center", padding: space.xl, gap: space.md }}>
          <Text {...typography.title} fontWeight="semibold" color={colors.text}>
            No chats yet
          </Text>
          <Text {...typography.callout} color={colors.textMuted} textAlign="center">
            Start one here, or keep going with a chat from Argos on your computer: it shows up in this list.
          </Text>
        </View>
      ) : (
        <List
          dataSource={dataSource}
          renderers={renderers}
          refreshControl={refreshControl}
          contentPadding={{ bottom: insets.bottom + space.lg }}
          layout={{ flex: 1 }}
        />
      )}

      {actionsFor ? (
        <ChatActionsSheet
          client={client}
          chat={actionsFor}
          onClose={() => setActionsFor(null)}
          onDone={() => void refresh()}
        />
      ) : null}
    </View>
  );
}

export function ChatRow({
  row,
  onOpen,
  onLongPress,
}: {
  row: ChatRowData;
  onOpen: () => void;
  /** Opens the chat's actions (rename, pin, archive, delete). */
  onLongPress?: () => void;
}) {
  const badge = row.badge ? BADGES[row.badge] : null;
  return (
    <Pressable
      onPress={onOpen}
      onLongPress={onLongPress}
      layout={{ paddingHorizontal: space.lg, paddingVertical: space.md, gap: 4 }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
        {row.pinned ? <Icon name="pin" size={size.icon.xs} color={colors.textMuted} /> : null}
        <Text {...typography.body} fontWeight="medium" color={colors.text} numberOfLines={1} layout={{ flexShrink: 1 }}>
          {row.title}
        </Text>
        {badge ? (
          <Text {...typography.caption} fontWeight="semibold" color={badge.color} layout={{ flexShrink: 0 }}>
            {badge.label}
          </Text>
        ) : null}
      </View>
      <Text {...typography.footnote} color={colors.textMuted} numberOfLines={1}>
        {row.details}
      </Text>
    </Pressable>
  );
}
