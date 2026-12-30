import { useCallback, useEffect, useMemo, useState } from "react";
import { listenForLinks } from "../lib/device";
import { chatFromLink } from "../lib/push";
import { ListDataSource, List, Text, View } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import { buildChatRows, matchesFilter, sameChatRow, sectionChatRows } from "../lib/chatRows";
import type { ChatBadge, ChatFilter, ChatRowData } from "../lib/chatRows";
import { describeConnection } from "../lib/connection";
import { pinnedFirst } from "../lib/conversations";
import { useServer } from "../lib/server";
import { useConnection, useNow } from "../lib/useConnection";
import { useConversations } from "../lib/useConversations";
import type { Conversation } from "../lib/useConversations";
import { ChatActionsSheet } from "../ui/ChatActionsSheet";
import { ConnectionBanner, TONE_COLOR } from "../ui/ConnectionBanner";
import { Icon } from "../ui/Icon";
import { EmptyState, LoadingRows, Mark, RowTile, SectionTitle } from "../ui/ListParts";
import { Button, Pressable } from "../ui/Pressable";
import { IconButton, Pill } from "../ui/ScreenHeader";
import { TabHeader } from "../ui/TabHeader";
import { colors, radius, size, space, typography } from "../ui/theme";
import { useHomeNavigation } from "./useHomeNavigation";

type Rows = { section: string; chat: ChatRowData; more: { loading: boolean } };

const BADGES: Record<ChatBadge, { label: string; color: string }> = {
  attention: { label: "Needs you", color: colors.attention },
  online: { label: "Working…", color: colors.online },
  danger: { label: "Error", color: colors.danger },
};

const FILTERS: Array<{ value: ChatFilter; label: string; empty: string }> = [
  { value: "all", label: "All", empty: "" },
  { value: "attention", label: "Needs you", empty: "No chat is waiting for you." },
  { value: "working", label: "Working", empty: "No chat is running right now." },
];

type ChatsNavigation = ReturnType<typeof useHomeNavigation<"Chats">>["stack"];

export function ChatsScreen() {
  const { tab, stack: navigation } = useHomeNavigation<"Chats">();
  const { client, agents, projects, refreshProjects } = useServer();
  const { conversations, loaded, error, hasMore, refresh, loadMore } = useConversations(client);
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
  const [filter, setFilter] = useState<ChatFilter>("all");
  const shown = useMemo(() => rows.filter((row) => matchesFilter(row, filter)), [rows, filter]);
  // The tab's badge counts the chats waiting for an answer.
  const waiting = rows.filter((row) => row.badge === "attention").length;
  useEffect(() => tab.setOptions({ tabBarBadge: waiting > 0 ? waiting : undefined }), [tab, waiting]);
  const dataSource = useMemo(
    () =>
      new ListDataSource<Rows>({
        isContentEqualByType: {
          section: (a, b) => a.data === b.data,
          chat: (a, b) => sameChatRow(a.data, b.data),
          more: (a, b) => a.data.loading === b.data.loading,
        },
      }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  // Tapping a push notification opens argos://chat/<id>; Chats is the first tab of the stack's
  // root, so it's always mounted to route those links.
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
      ...sectionChatRows(shown).flatMap((section) => [
        { key: section.title, type: "section" as const, data: section.title },
        ...section.rows.map((row) => ({ key: row.chat.id, type: "chat" as const, data: row })),
      ]),
      ...(hasMore ? [{ key: "more", type: "more" as const, data: { loading: false } }] : []),
    ]);
  }, [dataSource, shown, hasMore]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      section: ({ item }) => <SectionTitle title={item.data} />,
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
      <ChatsHeader navigation={navigation} onOpenConnection={openConnection} />

      <ConnectionBanner onOpenDetails={openConnection} />

      <ChatFilterBar visible={conversations.length > 0} filter={filter} onChange={setFilter} />

      <ChatsBody
        loaded={loaded}
        error={error}
        conversations={conversations}
        shown={shown}
        hasMore={hasMore}
        filter={filter}
        loadMore={loadMore}
        dataSource={dataSource}
        renderers={renderers}
        refreshControl={refreshControl}
      />

      <NewChatButton onPress={() => navigation.push("Chat", { sessionId: null })} />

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

function ChatsHeader({ navigation, onOpenConnection }: { navigation: ChatsNavigation; onOpenConnection: () => void }) {
  const { client, connection } = useServer();
  const connectionInfo = useConnection(client);
  const connectionSummary = describeConnection(connectionInfo, useNow(false));
  return (
    <TabHeader title="Chats" trailing={<IconButton icon="search" framed onPress={() => navigation.push("Search")} />}>
      <Pressable
        onPress={onOpenConnection}
        layout={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingVertical: 2 }}
      >
        <View
          layout={{ width: size.statusDot, height: size.statusDot }}
          style={{ cornerRadius: radius.pill, background: TONE_COLOR[connectionSummary.tone] }}
        />
        <Text {...typography.footnote} color={colors.textMuted} numberOfLines={1} layout={{ flexShrink: 1 }}>
          {`${connection.serverName} · ${connectionSummary.label}`}
        </Text>
      </Pressable>
    </TabHeader>
  );
}

function ChatFilterBar({
  visible,
  filter,
  onChange,
}: {
  visible: boolean;
  filter: ChatFilter;
  onChange: (filter: ChatFilter) => void;
}) {
  if (!visible) {
    return null;
  }
  return (
    <View layout={{ flexDirection: "row", gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.xs }}>
      {FILTERS.map(({ value, label }) => (
        <Pill key={value} label={label} active={filter === value} onPress={() => onChange(value)} />
      ))}
    </View>
  );
}

function ChatsBody({
  loaded,
  error,
  conversations,
  shown,
  hasMore,
  filter,
  loadMore,
  dataSource,
  renderers,
  refreshControl,
}: {
  loaded: boolean;
  error: string | null;
  conversations: Array<Conversation>;
  shown: Array<ChatRowData>;
  hasMore: boolean;
  filter: ChatFilter;
  loadMore: () => Promise<void>;
  dataSource: ListDataSource<Rows>;
  renderers: ListRenderers<Rows>;
  refreshControl: { onRefresh: () => void; refreshing: boolean; tintColor: string };
}) {
  let content;
  if (!loaded) {
    content = <LoadingRows />;
  } else if (conversations.length === 0) {
    content = <NoChats />;
  } else if (shown.length === 0) {
    content = <FilterEmpty filter={filter} hasMore={hasMore} loadMore={loadMore} />;
  } else {
    content = (
      <List
        dataSource={dataSource}
        renderers={renderers}
        refreshControl={refreshControl}
        contentPadding={{ bottom: size.button + space.xxl }}
        layout={{ flex: 1 }}
      />
    );
  }
  return (
    <>
      {error ? (
        <Text
          {...typography.subhead}
          color={colors.danger}
          layout={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}
        >
          {error}
        </Text>
      ) : null}
      {content}
    </>
  );
}

function NoChats() {
  return (
    <EmptyState
      picture={<Mark width={size.mark.empty} />}
      title="No chats yet"
      text="Start one here, or keep going with a chat from Argos on your computer: it shows up in this list."
    />
  );
}

function FilterEmpty({
  filter,
  hasMore,
  loadMore,
}: {
  filter: ChatFilter;
  hasMore: boolean;
  loadMore: () => Promise<void>;
}) {
  return (
    <EmptyState
      picture={<RowTile icon="message" />}
      title={hasMore ? "Nothing here yet" : "All clear"}
      text={
        hasMore
          ? "None of the chats loaded so far match. Older ones might."
          : (FILTERS.find((entry) => entry.value === filter)?.empty ?? "")
      }
      action={hasMore ? <Button label="Load older chats" variant="quiet" onPress={() => void loadMore()} /> : null}
    />
  );
}

function NewChatButton({ onPress }: { onPress: () => void }) {
  return (
    <View layout={{ position: "absolute", right: space.lg, bottom: space.lg }}>
      <Pressable
        onPress={onPress}
        layout={{
          height: size.button,
          paddingLeft: space.lg,
          paddingRight: space.xl - space.xs,
          flexDirection: "row",
          alignItems: "center",
          gap: space.sm,
        }}
        style={{ cornerRadius: radius.lg, background: colors.accent }}
      >
        <Icon name="plus" size={size.icon.md} color={colors.accentText} />
        <Text {...typography.callout} fontWeight="semibold" color={colors.accentText}>
          New chat
        </Text>
      </Pressable>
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
      layout={{
        paddingHorizontal: space.lg,
        paddingVertical: space.md,
        flexDirection: "row",
        alignItems: "center",
        gap: space.md,
      }}
    >
      <RowTile icon="message" project={row.projectName} dot={badge?.color} />
      <View layout={{ flex: 1, gap: 2 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
          <Text {...typography.body} fontWeight="medium" color={colors.text} numberOfLines={1} layout={{ flex: 1 }}>
            {row.title}
          </Text>
          {row.pinned ? <Icon name="pin" size={size.icon.xs} color={colors.textFaint} /> : null}
          <Text {...typography.caption} color={colors.textFaint} layout={{ flexShrink: 0 }}>
            {row.time}
          </Text>
        </View>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
          <Text {...typography.footnote} color={colors.textMuted} numberOfLines={1} layout={{ flex: 1 }}>
            {row.details}
          </Text>
          {badge ? (
            <Text {...typography.caption} fontWeight="semibold" color={badge.color} layout={{ flexShrink: 0 }}>
              {badge.label}
            </Text>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}
