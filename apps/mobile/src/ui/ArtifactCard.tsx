import { Text, View } from "nitro-ui-renderer";
import { artifactDisplayTitle, artifactTypeLabel } from "../lib/artifacts";
import type { Artifact } from "../lib/artifacts";
import { Icon } from "./Icon";
import { artifactIconName } from "./artifactIcons";
import { Pressable } from "./Pressable";
import { colors, radius, size, space, typography } from "./theme";

/** An artifact inside an assistant message. Tapping opens it in the Workspace. */
export function ArtifactCard({ artifact, onPress }: { artifact: Artifact; onPress: () => void }) {
  const meta = [artifactTypeLabel(artifact.type), artifact.language, artifact.loading ? "generating…" : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <Pressable
      onPress={onPress}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: space.md,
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
