import { useEffect, useMemo, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { createListDataSource, List, Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import { useServer } from "../lib/server";
import { fileName, listDirectory, searchFiles } from "../lib/workspace";
import type { FileNode } from "../lib/workspace";
import { Field } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { Pressable } from "../ui/Pressable";
import { ScreenHeader } from "../ui/ScreenHeader";
import { colors, size, space, typography } from "../ui/theme";
import type { Routes, ScreenNavigation } from "./routes";

type Rows = { node: { node: FileNode; showPath: boolean } };

type Loaded =
  | { state: "loading"; key: string }
  | { state: "failed"; key: string; message: string }
  | { state: "ready"; key: string; nodes: Array<FileNode> };

const SEARCH_DELAY_MS = 300;

/** Browses a project folder on the server; search looks through the whole project. */
export function FilesScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<ScreenNavigation<"Files">>();
  const route = useRoute<{ key: string; name: "Files"; params: Routes["Files"] }>();
  const { root, path } = route.params;
  const { client } = useServer();
  const [query, setQuery] = useState("");
  const needle = query.trim();
  const loadKey = needle ? `search:${needle}` : `dir:${path}`;
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading", key: loadKey });

  useEffect(() => {
    let current = true;
    const timer = setTimeout(
      () => {
        const load = needle ? searchFiles(client, root, needle) : listDirectory(client, root, path);
        load
          .then((nodes) => {
            if (current) {
              setLoaded({ state: "ready", key: loadKey, nodes });
            }
          })
          .catch((error: unknown) => {
            if (current) {
              const message = error instanceof Error ? error.message : "Couldn't read this folder.";
              setLoaded({ state: "failed", key: loadKey, message });
            }
          });
      },
      needle ? SEARCH_DELAY_MS : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [client, root, path, needle, loadKey]);

  const shown = loaded.key === loadKey ? loaded : null;
  const nodes = useMemo(() => (shown?.state === "ready" ? shown.nodes : []), [shown]);

  const dataSource = useMemo(
    () => createListDataSource<Rows>({ isContentEqualByType: { node: (a, b) => a.data.node === b.data.node } }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    dataSource.replaceData(
      nodes.map((node) => ({ key: node.path, type: "node" as const, data: { node, showPath: needle.length > 0 } })),
    );
  }, [dataSource, nodes, needle]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      node: ({ item }) => {
        const { node, showPath } = item.data;
        return (
          <Pressable
            onPress={() =>
              node.isDirectory
                ? navigation.push("Files", { root, path: node.path })
                : navigation.push("FileView", { root, path: node.path })
            }
            layout={{
              paddingHorizontal: space.lg,
              paddingVertical: space.md,
              flexDirection: "row",
              alignItems: "center",
              gap: space.md,
            }}
          >
            <Icon
              name={node.isDirectory ? "folder" : "file"}
              size={size.icon.md}
              color={node.isDirectory ? colors.link : colors.textMuted}
            />
            <View layout={{ flex: 1 }}>
              <Text {...typography.body} color={colors.text} numberOfLines={1}>
                {node.name}
              </Text>
              {showPath ? (
                <Text {...typography.footnote} color={colors.textFaint} numberOfLines={1}>
                  {relativeTo(root, node.path)}
                </Text>
              ) : null}
            </View>
            {node.isDirectory ? <Icon name="chevronRight" size={size.icon.sm} color={colors.textFaint} /> : null}
          </Pressable>
        );
      },
    }),
    [navigation, root],
  );

  const empty = !shown
    ? needle
      ? "Searching…"
      : "Loading…"
    : shown.state === "loading"
      ? "Loading…"
      : shown.state === "failed"
        ? shown.message
        : nodes.length === 0
          ? needle
            ? "No files match."
            : "This folder is empty."
          : null;

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScreenHeader
        title={path === root ? (route.params.name ?? fileName(root)) : fileName(path)}
        subtitle={path === root ? root : relativeTo(root, path)}
        onBack={() => navigation.goBack()}
      />
      {path === root ? (
        <View layout={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}>
          <Field label="Find a file" placeholder="Name or part of a path" onChange={setQuery} />
        </View>
      ) : null}
      {empty ? (
        <Text
          {...typography.callout}
          color={shown?.state === "failed" ? colors.danger : colors.textMuted}
          textAlign="center"
          layout={{ padding: space.xl }}
        >
          {empty}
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

function relativeTo(root: string, path: string): string {
  const normalizedRoot = root.replaceAll("\\", "/").replace(/\/$/, "");
  const normalized = path.replaceAll("\\", "/");
  return normalized.startsWith(`${normalizedRoot}/`) ? normalized.slice(normalizedRoot.length + 1) : normalized;
}
