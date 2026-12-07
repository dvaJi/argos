import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { listenForLinks } from "../lib/device";
import { chatFromLink } from "../lib/push";
import { createListDataSource, List, Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import { describeConnection } from "../lib/connection";
import { pinnedFirst } from "../lib/conversations";
import { projectLabel } from "../lib/projects";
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

type Rows = { chat: Conversation; more: { loading: boolean } };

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
  const dataSource = useMemo(
    () => createListDataSource<Rows>({ isContentEqualByType: { chat: (a, b) => a.data === b.data } }),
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
      ...pinnedFirst(conversations).map((chat) => ({ key: chat.id, type: "chat" as const, data: chat })),
      ...(hasMore ? [{ key: "more", type: "more" as const, data: { loading: false } }] : []),
    ]);
  }, [dataSource, conversations, hasMore]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      chat: ({ item }) => (
        <ChatRow
          chat={item.data}
          agentName={agentNames.get(item.data.agentId) ?? item.data.agentId}
          projectName={projectLabel(item.data.projectDir, projects)}
          onOpen={() =>
            navigation.push("Chat", {
              sessionId: item.data.id,
              title: item.data.title,
              agentName: agentNames.get(item.data.agentId),
              projectDir: item.data.projectDir,
            })
          }
          onLongPress={() => setActionsFor(item.data)}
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
    [agentNames, navigation, loadMore, projects],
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
            <IconButton icon="zap" onPress={() => navigation.push("Automations")} />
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
  chat,
  agentName,
  projectName,
  onOpen,
  onLongPress,
}: {
  chat: Conversation;
  agentName: string;
  /** Project shown in the details line; empty to leave it out. */
  projectName: string;
  onOpen: () => void;
  /** Opens the chat's actions (rename, pin, archive, delete). */
  onLongPress?: () => void;
}) {
  const badge =
    chat.status === "blocked"
      ? { label: "Needs you", color: colors.attention }
      : chat.status === "generating"
        ? { label: "Working…", color: colors.online }
        : chat.status === "error"
          ? { label: "Error", color: colors.danger }
          : null;
  return (
    <Pressable
      onPress={onOpen}
      onLongPress={onLongPress}
      layout={{ paddingHorizontal: space.lg, paddingVertical: space.md, gap: 4 }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
        {chat.pinned ? <Icon name="pin" size={size.icon.xs} color={colors.textMuted} /> : null}
        <Text {...typography.body} fontWeight="medium" color={colors.text} numberOfLines={1} layout={{ flexShrink: 1 }}>
          {chat.title.trim() || "Untitled chat"}
        </Text>
        {badge ? (
          <Text {...typography.caption} fontWeight="semibold" color={badge.color} layout={{ flexShrink: 0 }}>
            {badge.label}
          </Text>
        ) : null}
      </View>
      <Text {...typography.footnote} color={colors.textMuted} numberOfLines={1}>
        {[agentName, projectName, relativeTime(chat.updatedAt)].filter(Boolean).join(" · ")}
      </Text>
    </Pressable>
  );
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
