import { useEffect, useMemo, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { createListDataSource, List, Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import { useServer } from "../lib/server";
import { fileName, MAX_FILE_CHARS, readText } from "../lib/workspace";
import { Markdown } from "../ui/Markdown";
import { Pill, ScreenHeader } from "../ui/ScreenHeader";
import { colors, space, typography } from "../ui/theme";
import type { Routes, ScreenNavigation } from "./routes";

type Rows = { line: { number: number; text: string } };

type Loaded =
  | { state: "loading" }
  | { state: "failed"; message: string }
  | { state: "ready"; text: string | null; cut: boolean };

/** Reads a text file on the server: code line by line, Markdown rendered (or as source). */
export function FileViewScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<ScreenNavigation<"FileView">>();
  const route = useRoute<{ key: string; name: "FileView"; params: Routes["FileView"] }>();
  const { root, path } = route.params;
  const { client } = useServer();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const isMarkdown = /\.(md|mdx|markdown)$/i.test(path);
  const [asSource, setAsSource] = useState(false);

  useEffect(() => {
    readText(client, root, path)
      .then((text) =>
        setLoaded({
          state: "ready",
          text: text === null ? null : text.slice(0, MAX_FILE_CHARS),
          cut: (text?.length ?? 0) > MAX_FILE_CHARS,
        }),
      )
      .catch((error: unknown) =>
        setLoaded({ state: "failed", message: error instanceof Error ? error.message : "Couldn't read the file." }),
      );
  }, [client, root, path]);

  const text = loaded.state === "ready" ? loaded.text : null;
  const lines = useMemo(() => (text === null ? [] : text.split("\n")), [text]);

  const dataSource = useMemo(
    () => createListDataSource<Rows>({ isContentEqualByType: { line: (a, b) => a.data.text === b.data.text } }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    dataSource.replaceData(
      lines.map((line, index) => ({
        key: String(index),
        type: "line" as const,
        data: { number: index + 1, text: line },
      })),
    );
  }, [dataSource, lines]);

  const gutter = String(lines.length).length;
  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      line: ({ item }) => (
        <View layout={{ flexDirection: "row", paddingHorizontal: space.md, gap: space.md }}>
          <Text {...typography.code} color={colors.textFaint}>
            {String(item.data.number).padStart(gutter, " ")}
          </Text>
          <Text {...typography.code} color={colors.codeText} layout={{ flex: 1 }}>
            {item.data.text || " "}
          </Text>
        </View>
      ),
    }),
    [gutter],
  );

  const message =
    loaded.state === "loading"
      ? "Reading…"
      : loaded.state === "failed"
        ? loaded.message
        : text === null
          ? "This file can't be shown as text (it's missing or binary)."
          : null;
  const rendered = isMarkdown && !asSource && text !== null;

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScreenHeader
        title={fileName(path)}
        subtitle={loaded.state === "ready" && loaded.cut ? "Showing the first 200 KB" : null}
        onBack={() => navigation.goBack()}
        trailing={
          isMarkdown && text !== null ? (
            <Pill label={asSource ? "Preview" : "Source"} onPress={() => setAsSource((value) => !value)} />
          ) : null
        }
      />
      {message ? (
        <Text
          {...typography.callout}
          color={loaded.state === "failed" ? colors.danger : colors.textMuted}
          textAlign="center"
          layout={{ padding: space.xl }}
        >
          {message}
        </Text>
      ) : rendered ? (
        <MarkdownBody text={text ?? ""} bottom={insets.bottom} />
      ) : (
        <List
          dataSource={dataSource}
          renderers={renderers}
          contentPadding={{ top: space.sm, bottom: insets.bottom + space.lg }}
          layout={{ flex: 1 }}
        />
      )}
    </View>
  );
}

/** Rendered Markdown in a list of blocks (split at blank lines), so long documents stay smooth. */
function MarkdownBody({ text, bottom }: { text: string; bottom: number }) {
  const blocks = useMemo(() => splitBlocks(text), [text]);
  const dataSource = useMemo(
    () =>
      createListDataSource<{ block: { text: string } }>({
        isContentEqualByType: { block: (a, b) => a.data.text === b.data.text },
      }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    dataSource.replaceData(
      blocks.map((block, index) => ({ key: String(index), type: "block", data: { text: block } })),
    );
  }, [dataSource, blocks]);
  const renderers = useMemo<ListRenderers<{ block: { text: string } }>>(
    () => ({
      block: ({ item }) => (
        <View layout={{ paddingHorizontal: space.lg, paddingBottom: space.md }}>
          <Markdown text={item.data.text} />
        </View>
      ),
    }),
    [],
  );
  return (
    <List
      dataSource={dataSource}
      renderers={renderers}
      contentPadding={{ top: space.sm, bottom: bottom + space.lg }}
      layout={{ flex: 1 }}
    />
  );
}

/** Markdown split at blank lines outside code fences. */
export function splitBlocks(text: string): Array<string> {
  const blocks: Array<string> = [];
  let current: Array<string> = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
    }
    if (!fenced && line.trim() === "" && current.length > 0) {
      blocks.push(current.join("\n"));
      current = [];
    } else if (fenced || line.trim() !== "") {
      current.push(line);
    }
  }
  if (current.length > 0) {
    blocks.push(current.join("\n"));
  }
  return blocks;
}
