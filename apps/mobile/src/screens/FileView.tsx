import { useEffect, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import { useServer } from "../lib/server";
import { fileName, MAX_FILE_CHARS, readText } from "../lib/workspace";
import { CodeList } from "../ui/CodeList";
import { MarkdownBlocks } from "../ui/MarkdownBlocks";
import { Pill, ScreenHeader } from "../ui/ScreenHeader";
import { colors, space, typography } from "../ui/theme";
import type { Routes, ScreenNavigation } from "./routes";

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
        <MarkdownBlocks text={text ?? ""} bottom={insets.bottom + space.lg} />
      ) : (
        <CodeList text={text ?? ""} bottom={insets.bottom + space.lg} />
      )}
    </View>
  );
}
