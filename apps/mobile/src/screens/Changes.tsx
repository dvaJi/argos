import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { createListDataSource, List, Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import { useServer } from "../lib/server";
import { CHANGE_LETTER, fetchGitState, fileName, parentFolder } from "../lib/workspace";
import type { GitChange, GitChangeType, GitState } from "../lib/workspace";
import { Icon } from "../ui/Icon";
import { Pressable } from "../ui/Pressable";
import { HeaderActions, IconButton, ScreenHeader } from "../ui/ScreenHeader";
import { colors, radius, size, space, typography } from "../ui/theme";
import type { Routes, ScreenNavigation } from "./routes";

type Rows = { change: { change: GitChange } };

type Loaded = { state: "loading" } | { state: "failed"; message: string } | { state: "ready"; git: GitState | null };

const CHANGE_COLOR: Record<GitChangeType, string> = {
  modified: colors.attention,
  added: colors.diffAdded,
  untracked: colors.diffAdded,
  deleted: colors.diffRemoved,
  renamed: colors.link,
  copied: colors.link,
  ignored: colors.textFaint,
  unmerged: colors.danger,
};

/** The project's uncommitted changes (git status); a file opens its diff. */
export function ChangesScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<ScreenNavigation<"Changes">>();
  const route = useRoute<{ key: string; name: "Changes"; params: Routes["Changes"] }>();
  const { root, name } = route.params;
  const { client } = useServer();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });

  const load = useCallback(() => {
    fetchGitState(client, root)
      .then((git) => setLoaded({ state: "ready", git }))
      .catch((error: unknown) =>
        setLoaded({ state: "failed", message: error instanceof Error ? error.message : "Couldn't read the changes." }),
      );
  }, [client, root]);
  useEffect(() => load(), [load]);

  // The agent changes files while it works: refresh when a turn ends.
  useEffect(
    () =>
      client.onEvent((event) => {
        if (event === "chat.stream.completed") {
          load();
        }
      }),
    [client, load],
  );

  const git = loaded.state === "ready" ? loaded.git : null;
  const changes = useMemo(() => (git?.changes ?? []).filter((change) => change.type !== "ignored"), [git]);

  const dataSource = useMemo(
    () => createListDataSource<Rows>({ isContentEqualByType: { change: (a, b) => a.data.change === b.data.change } }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    dataSource.replaceData(
      changes.map((change) => ({ key: change.relativePath, type: "change" as const, data: { change } })),
    );
  }, [dataSource, changes]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      change: ({ item }) => {
        const { change } = item.data;
        const folder = parentFolder(change.relativePath);
        return (
          <Pressable
            onPress={() => navigation.push("Diff", { root, change })}
            layout={{
              paddingHorizontal: space.lg,
              paddingVertical: space.md,
              flexDirection: "row",
              alignItems: "center",
              gap: space.md,
            }}
          >
            <View
              layout={{ width: size.icon.lg, height: size.icon.lg, justifyContent: "center", alignItems: "center" }}
              style={{ cornerRadius: radius.hairline, background: colors.surfaceRaised }}
            >
              <Text {...typography.caption} fontWeight="bold" color={CHANGE_COLOR[change.type]}>
                {CHANGE_LETTER[change.type]}
              </Text>
            </View>
            <View layout={{ flex: 1 }}>
              <Text {...typography.body} color={colors.text} numberOfLines={1}>
                {fileName(change.relativePath)}
              </Text>
              {folder || change.previousPath ? (
                <Text {...typography.footnote} color={colors.textFaint} numberOfLines={1}>
                  {change.previousPath ? `from ${change.previousPath}` : folder}
                </Text>
              ) : null}
            </View>
            {change.stagedStatus && change.stagedStatus.trim() ? (
              <Text {...typography.caption} color={colors.textFaint}>
                staged
              </Text>
            ) : null}
            <Icon name="chevronRight" size={size.icon.sm} color={colors.textFaint} />
          </Pressable>
        );
      },
    }),
    [navigation, root],
  );

  const subtitle = git
    ? [
        git.branch ? `on ${git.branch}` : "detached",
        git.ahead ? `${git.ahead} to push` : null,
        git.behind ? `${git.behind} to pull` : null,
        `${changes.length} ${changes.length === 1 ? "change" : "changes"}`,
      ]
        .filter(Boolean)
        .join(" · ")
    : name;

  const empty =
    loaded.state === "loading"
      ? "Reading changes…"
      : loaded.state === "failed"
        ? loaded.message
        : !git
          ? "This project isn't a git repository."
          : changes.length === 0
            ? "No uncommitted changes. Everything is committed."
            : null;

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScreenHeader
        title="Changes"
        subtitle={subtitle}
        onBack={() => navigation.goBack()}
        trailing={
          <HeaderActions>
            <IconButton icon="refresh" onPress={load} />
          </HeaderActions>
        }
      />
      {empty ? (
        <View layout={{ flex: 1, alignItems: "center", padding: space.xl, gap: space.md }}>
          <Icon name="gitBranch" size={size.icon.lg} color={colors.textFaint} />
          <Text
            {...typography.callout}
            color={loaded.state === "failed" ? colors.danger : colors.textMuted}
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
