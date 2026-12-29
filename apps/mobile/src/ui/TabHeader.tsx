import type { ReactNode } from "react";
import { Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import { colors, space, typography } from "./theme";

/** The large title of a tab's screen, with a line under it and optional trailing actions. */
export function TabHeader({
  title,
  children,
  trailing,
}: {
  title: string;
  /** Under the title. */
  children?: ReactNode;
  trailing?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View
      layout={{
        paddingTop: insets.top + space.md,
        paddingHorizontal: space.lg,
        paddingBottom: space.md,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: space.md,
      }}
    >
      <View layout={{ flex: 1 }}>
        <Text {...typography.largeTitle} color={colors.text} numberOfLines={1}>
          {title}
        </Text>
        {children}
      </View>
      {trailing}
    </View>
  );
}
