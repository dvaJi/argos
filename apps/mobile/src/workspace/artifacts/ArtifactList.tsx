import { useEffect, useMemo } from "react";
import { createListDataSource, List, Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ListRenderers } from "nitro-ui-renderer";
import { artifactDisplayTitle, artifactKey, artifactTypeLabel } from "../../lib/artifacts";
import type { Artifact } from "../../lib/artifacts";
import { artifactIconName } from "../../ui/artifactIcons";
import { Icon } from "../../ui/Icon";
import { Pressable } from "../../ui/Pressable";
import { colors, radius, size, space, typography } from "../../ui/theme";

type Rows = { artifact: Artifact };

export function ArtifactList({
  artifacts,
  loading,
  error,
  onOpen,
}: {
  artifacts: Array<Artifact>;
  loading: boolean;
  error: string | null;
  onOpen: (artifact: Artifact) => void;
}) {
  const insets = useSafeAreaInsets();
  const dataSource = useMemo(
    () => createListDataSource<Rows>({ isContentEqualByType: { artifact: (a, b) => a.data === b.data } }),
    [],
  );
  useEffect(() => () => dataSource.release(), [dataSource]);
  useEffect(() => {
    dataSource.replaceData(
      artifacts.map((artifact) => ({ key: artifactKey(artifact), type: "artifact" as const, data: artifact })),
    );
  }, [artifacts, dataSource]);

  const renderers = useMemo<ListRenderers<Rows>>(
    () => ({
      artifact: ({ item }) => <ArtifactRow artifact={item.data} onOpen={onOpen} />,
    }),
    [onOpen],
  );

  if (loading && artifacts.length === 0) {
    return (
      <Text {...typography.callout} color={colors.textMuted} textAlign="center" layout={{ padding: space.xl }}>
        Loading artifacts…
      </Text>
    );
  }
  if (error && artifacts.length === 0) {
    return (
      <Text {...typography.callout} color={colors.danger} textAlign="center" layout={{ padding: space.xl }}>
        {error}
      </Text>
    );
  }
  if (artifacts.length === 0) {
    return (
      <Text {...typography.callout} color={colors.textMuted} textAlign="center" layout={{ padding: space.xl }}>
        No artifacts in this chat yet.
      </Text>
    );
  }
  return (
    <List
      dataSource={dataSource}
      renderers={renderers}
      contentPadding={{ top: space.sm, bottom: insets.bottom + space.lg }}
      layout={{ flex: 1 }}
    />
  );
}

function ArtifactRow({ artifact, onOpen }: { artifact: Artifact; onOpen: (artifact: Artifact) => void }) {
  const meta = [artifactTypeLabel(artifact.type), artifact.language, artifact.loading ? "generating…" : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <Pressable
      onPress={() => onOpen(artifact)}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: space.md,
        marginHorizontal: space.lg,
        marginBottom: space.sm,
        padding: space.md,
        borderWidth: 1,
      }}
      style={{ background: colors.surface, borderColor: colors.border, cornerRadius: radius.md }}
    >
      <View
        layout={{ width: size.iconButton, height: size.iconButton, justifyContent: "center", alignItems: "center" }}
        style={{ background: colors.surfaceRaised, cornerRadius: radius.sm }}
      >
        <Icon name={artifactIconName(artifact.type)} size={size.icon.md} color={colors.text} />
      </View>
      <View layout={{ flex: 1, gap: 2 }}>
        <Text {...typography.subhead} fontWeight="semibold" color={colors.text} numberOfLines={1}>
          {artifactDisplayTitle(artifact)}
        </Text>
        <Text {...typography.footnote} color={colors.textMuted} numberOfLines={1}>
          {meta}
        </Text>
      </View>
      <Icon name="chevronRight" size={size.icon.sm} color={colors.textFaint} />
    </Pressable>
  );
}
