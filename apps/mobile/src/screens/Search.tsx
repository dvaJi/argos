import { useEffect, useMemo, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import { createListDataSource, List, Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import { projectLabel } from "../lib/projects";
import { searchChats } from "../lib/search";
import type { SearchResult } from "../lib/search";
import { useServer } from "../lib/server";
import { Field } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { Pressable } from "../ui/Pressable";
import { ScreenHeader } from "../ui/ScreenHeader";
import { colors, size, space, typography } from "../ui/theme";
import { relativeTime } from "./Chats";
import type { ScreenNavigation } from "./routes";

type Rows = { result: { result: SearchResult } };

/** Wait this long after the last keystroke before searching. */
const SEARCH_DELAY_MS = 350;
const MIN_QUERY = 2;

type Found =
  | { state: "idle" }
  | { state: "searching"; query: string }
  | { state: "done"; query: string; results: Array<SearchResult> }
  | { state: "failed"; query: string; message: string };

/** Finds chats by title or by anything said in them, on every chat on the server. */
export function SearchScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<ScreenNavigation<"Search">>();
  const { client, projects } = useServer();
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found>({ state: "idle" });
  const needle = query.trim();

  useEffect(() => {
    if (needle.length < MIN_QUERY) {
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      setFound({ state: "searching", query: needle });
      searchChats(client, needle)
        .then((results) => current && setFound({ state: "done", query: needle, results }))
        .catch(
          (error: unknown) =>
            current &&
            setFound({
              state: "failed",
              query: needle,
              message: error instanceof Error ? error.message : "Search failed.",
            }),
        );
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [client, needle]);

  // Results only count for the text in the field now.
  const shown = needle.length >= MIN_QUERY && "query" in found && found.query === needle ? found : null;
  const results = shown?.state === "done" ? shown.results : [];

  const dataSource = useMemo(
    () => createListDataSource<Rows>({ isContentEqualByType: { result: (a, b) => a.data === b.data } }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    dataSource.replaceData(
      results.map((result) => ({ key: result.sessionId, type: "result" as const, data: { result } })),
    );
  }, [dataSource, results]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      result: ({ item }) => {
        const { result } = item.data;
        return (
          <Pressable
            onPress={() =>
              navigation.push("Chat", {
                sessionId: result.sessionId,
                title: result.title,
                projectDir: result.projectDir,
              })
            }
            layout={{ paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.xs }}
          >
            <Text {...typography.body} fontWeight="medium" color={colors.text} numberOfLines={1}>
              {result.title.trim() || "Untitled chat"}
            </Text>
            {result.snippets.map((snippet, index) => (
              <Text key={index} {...typography.footnote} color={colors.textMuted} numberOfLines={2}>
                {`${snippet.role === "user" ? "You" : "Agent"}: ${snippet.text}`}
              </Text>
            ))}
            <Text {...typography.caption} color={colors.textFaint} numberOfLines={1}>
              {[projectLabel(result.projectDir, projects), relativeTime(result.updatedAt)].filter(Boolean).join(" · ")}
            </Text>
          </Pressable>
        );
      },
    }),
    [navigation, projects],
  );

  const empty =
    needle.length < MIN_QUERY
      ? "Search the titles and messages of all your chats."
      : !shown || shown.state === "searching"
        ? "Searching…"
        : shown.state === "failed"
          ? shown.message
          : results.length === 0
            ? `Nothing matches "${needle}".`
            : null;

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScreenHeader title="Search" onBack={() => navigation.goBack()} />
      <View layout={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}>
        <Field label="Search chats" placeholder="Words from a title or message" onChange={setQuery} />
      </View>
      {empty ? (
        <View layout={{ flex: 1, alignItems: "center", padding: space.xl, gap: space.md }}>
          <Icon name="search" size={size.icon.lg} color={colors.textFaint} />
          <Text
            {...typography.callout}
            color={shown?.state === "failed" ? colors.danger : colors.textMuted}
            textAlign="center"
          >
            {empty}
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
