import { useEffect, useMemo, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { createListDataSource, List, Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import { useServer } from "../lib/server";
import { diffStats, fetchFileDiff, fileName, MAX_FILE_CHARS, parseDiff, readText } from "../lib/workspace";
import type { DiffLine } from "../lib/workspace";
import { Pill, ScreenHeader } from "../ui/ScreenHeader";
import { colors, space, typography } from "../ui/theme";
import type { Routes, ScreenNavigation } from "./routes";

type Rows = { line: { line: DiffLine } };

type Loaded =
  | { state: "loading" }
  | { state: "failed"; message: string }
  | { state: "ready"; staged: Array<DiffLine>; unstaged: Array<DiffLine> };

const LINE_COLORS: Record<DiffLine["kind"], { text: string; background: string }> = {
  add: { text: colors.diffAdded, background: colors.diffAddedSurface },
  remove: { text: colors.diffRemoved, background: colors.diffRemovedSurface },
  context: { text: colors.codeText, background: "transparent" },
  hunk: { text: colors.link, background: colors.surface },
  meta: { text: colors.textFaint, background: "transparent" },
};

/** One file's diff: unstaged changes, or staged ones when that's all there is. New files show whole. */
export function DiffScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<ScreenNavigation<"Diff">>();
  const route = useRoute<{ key: string; name: "Diff"; params: Routes["Diff"] }>();
  const { root, change } = route.params;
  const { client } = useServer();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [side, setSide] = useState<"unstaged" | "staged" | null>(null);

  useEffect(() => {
    const load = async (): Promise<Loaded> => {
      if (change.type === "untracked") {
        // Git has no diff for a file it doesn't track yet: show its text as added.
        const text = (await readText(client, root, change.path)) ?? "";
        const lines = text
          .slice(0, MAX_FILE_CHARS)
          .split("\n")
          .map((line): DiffLine => ({ kind: "add", text: line }));
        return { state: "ready", staged: [], unstaged: lines };
      }
      const diff = await fetchFileDiff(client, root, change.path);
      return {
        state: "ready",
        staged: parseDiff(diff?.staged ?? ""),
        unstaged: parseDiff((diff?.unstaged ?? "").slice(0, MAX_FILE_CHARS)),
      };
    };
    load()
      .then(setLoaded)
      .catch((error: unknown) =>
        setLoaded({ state: "failed", message: error instanceof Error ? error.message : "Couldn't read the diff." }),
      );
  }, [client, root, change]);

  const ready = loaded.state === "ready" ? loaded : null;
  const hasBoth = Boolean(ready && ready.staged.length > 0 && ready.unstaged.length > 0);
  const shownSide = side ?? (ready && ready.unstaged.length === 0 ? "staged" : "unstaged");
  const lines = useMemo(() => (ready ? ready[shownSide] : []), [ready, shownSide]);
  const stats = diffStats(lines);

  const dataSource = useMemo(
    () => createListDataSource<Rows>({ isContentEqualByType: { line: (a, b) => a.data.line === b.data.line } }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    dataSource.replaceData(
      lines.map((line, index) => ({ key: `${shownSide}:${index}`, type: "line" as const, data: { line } })),
    );
  }, [dataSource, lines, shownSide]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      line: ({ item }) => {
        const { line } = item.data;
        const tone = LINE_COLORS[line.kind];
        const marker = line.kind === "add" ? "+" : line.kind === "remove" ? "−" : " ";
        return (
          <View
            layout={{ flexDirection: "row", paddingHorizontal: space.md, paddingVertical: 1, gap: space.sm }}
            style={{ background: tone.background }}
          >
            <Text {...typography.code} color={tone.text}>
              {marker}
            </Text>
            <Text {...typography.code} color={tone.text} layout={{ flex: 1 }}>
              {line.text || " "}
            </Text>
          </View>
        );
      },
    }),
    [],
  );

  const message =
    loaded.state === "loading"
      ? "Reading the diff…"
      : loaded.state === "failed"
        ? loaded.message
        : lines.length === 0
          ? change.type === "deleted"
            ? "This file was deleted."
            : "No text changes to show (binary file or mode change)."
          : null;

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScreenHeader
        title={fileName(change.relativePath)}
        subtitle={lines.length > 0 ? `+${stats.added} −${stats.removed} · ${change.relativePath}` : change.relativePath}
        onBack={() => navigation.goBack()}
      />
      {hasBoth ? (
        <View layout={{ flexDirection: "row", gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.sm }}>
          <Pill label="Not staged" active={shownSide === "unstaged"} onPress={() => setSide("unstaged")} />
          <Pill label="Staged" active={shownSide === "staged"} onPress={() => setSide("staged")} />
        </View>
      ) : null}
      {message ? (
        <Text
          {...typography.callout}
          color={loaded.state === "failed" ? colors.danger : colors.textMuted}
          textAlign="center"
          layout={{ padding: space.xl }}
        >
          {message}
        </Text>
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
