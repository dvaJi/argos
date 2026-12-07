import { Text, View, useSafeAreaInsets } from "nitro-ui-renderer";
import type { ReactNode } from "react";
import { Icon } from "./Icon";
import type { IconName } from "./Icon";
import { Pressable } from "./Pressable";
import { colors, radius, size, space, typography } from "./theme";

/** Round back button, title and subtitle, and optional trailing actions, under the status bar. */
export function ScreenHeader({
  title,
  subtitle,
  onBack,
  trailing,
}: {
  title: string;
  subtitle?: string | null;
  onBack: () => void;
  trailing?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View
      layout={{
        paddingTop: insets.top + space.sm,
        paddingHorizontal: space.lg,
        paddingBottom: space.md,
        flexDirection: "row",
        alignItems: "center",
        gap: space.md,
      }}
    >
      <IconButton icon="chevronLeft" onPress={onBack} framed />
      <View layout={{ flex: 1 }}>
        <Text {...typography.headline} fontWeight="bold" color={colors.text} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text {...typography.footnote} color={colors.textMuted} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailing}
    </View>
  );
}

/** A rounded group of header icon buttons. */
export function HeaderActions({ children }: { children: ReactNode }) {
  return (
    <View
      layout={{ flexDirection: "row", paddingHorizontal: space.xs, borderWidth: 1, flexShrink: 0 }}
      style={{ cornerRadius: radius.pill, background: colors.surface, borderColor: colors.border }}
    >
      {children}
    </View>
  );
}

/** A 40-point icon button; `framed` draws its own round background (otherwise it sits in `HeaderActions`). */
export function IconButton({
  icon,
  onPress,
  framed = false,
}: {
  icon: IconName;
  onPress: () => void;
  framed?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      layout={{
        width: size.iconButton,
        height: size.iconButton,
        justifyContent: "center",
        alignItems: "center",
        borderWidth: framed ? 1 : 0,
        flexShrink: 0,
      }}
      style={framed ? { cornerRadius: radius.pill, background: colors.surface, borderColor: colors.border } : undefined}
    >
      <Icon name={icon} size={size.icon.lg} color={colors.text} />
    </Pressable>
  );
}

/** Small pill button for header actions and inline choices. */
export function Pill({
  label,
  onPress,
  active = false,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      layout={{ paddingHorizontal: space.md, paddingVertical: space.sm, borderWidth: 1, flexShrink: 0 }}
      style={{
        cornerRadius: radius.pill,
        background: active ? colors.accent : colors.surface,
        borderColor: active ? colors.accent : colors.border,
      }}
    >
      <Text
        {...typography.subhead}
        fontWeight={active ? "semibold" : "regular"}
        color={active ? colors.accentText : disabled ? colors.textFaint : colors.text}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}
