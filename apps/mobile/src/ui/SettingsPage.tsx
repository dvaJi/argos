import { Children, Fragment } from "react";
import type { ReactNode } from "react";
import { ScrollView, ScrollViewContent, Text, View, useKeyboardInset, useSafeAreaInsets } from "nitro-ui-renderer";
import type { Notice } from "../lib/settings/useSettings";
import { Icon } from "./Icon";
import type { IconName } from "./Icon";
import { Pressable } from "./Pressable";
import { ScreenHeader } from "./ScreenHeader";
import { TabHeader } from "./TabHeader";
import { Toggle } from "./Toggle";
import { colors, radius, size, space, typography } from "./theme";

const TONE = { danger: colors.danger, ok: colors.online, muted: colors.textMuted };

/** A settings screen: header, the result of the last action, scrolling content, and an optional sheet. */
export function SettingsPage({
  title,
  subtitle,
  onBack,
  trailing,
  notice,
  sheet,
  children,
}: {
  title: string;
  subtitle?: string | null;
  /** Absent on the Settings tab itself, which has a large title instead. */
  onBack?: () => void;
  trailing?: ReactNode;
  notice?: Notice | null;
  /** An open `ActionSheet`. */
  sheet?: ReactNode;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  return (
    <View layout={{ flex: 1 }} style={{ background: colors.background }}>
      {onBack ? (
        <ScreenHeader title={title} subtitle={subtitle} onBack={onBack} trailing={trailing} />
      ) : (
        <TabHeader title={title} trailing={trailing}>
          {subtitle ? (
            <Text {...typography.footnote} color={colors.textMuted} numberOfLines={1}>
              {subtitle}
            </Text>
          ) : null}
        </TabHeader>
      )}
      {/* Above the scrolling part, so it shows wherever the tapped button was. */}
      {notice ? (
        <Text
          {...typography.subhead}
          color={TONE[notice.tone]}
          numberOfLines={4}
          layout={{ paddingHorizontal: space.lg, paddingBottom: space.md }}
        >
          {notice.text}
        </Text>
      ) : null}
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingTop: onBack ? 0 : space.sm,
            paddingHorizontal: space.lg,
            paddingBottom: insets.bottom + keyboardInset + space.xl,
            gap: space.xl,
          }}
        >
          {children}
        </ScrollViewContent>
      </ScrollView>
      {sheet}
    </View>
  );
}

/** A titled card; its rows are separated by lines. */
export function SettingsSection({
  title,
  footer,
  children,
}: {
  title?: string;
  footer?: string | null;
  children: ReactNode;
}) {
  return (
    <View layout={{ gap: space.sm }}>
      {title ? (
        <Text {...typography.caption} fontWeight="semibold" color={colors.textFaint}>
          {title.toUpperCase()}
        </Text>
      ) : null}
      <View
        layout={{ paddingHorizontal: space.lg, borderWidth: 1 }}
        style={{ cornerRadius: radius.lg, background: colors.surface, borderColor: colors.border }}
      >
        {Children.toArray(children).map((child, index) => (
          <Fragment key={index}>
            {index > 0 ? <View layout={{ height: 1 }} style={{ background: colors.border }} /> : null}
            {child}
          </Fragment>
        ))}
      </View>
      {footer ? <SettingsNote text={footer} /> : null}
    </View>
  );
}

/** Fields and buttons inside a section. */
export function SettingsForm({ children }: { children: ReactNode }) {
  return <View layout={{ paddingVertical: space.lg, gap: space.lg }}>{children}</View>;
}

export function SettingsNote({ text, tone = "muted" }: { text: string; tone?: "muted" | "danger" }) {
  return (
    <Text {...typography.footnote} color={tone === "danger" ? colors.danger : colors.textFaint}>
      {text}
    </Text>
  );
}

/**
 * A title with a detail line under it. `onPress` makes the text tappable (with a chevron when
 * there is no switch); `toggle` adds a switch that works on its own.
 */
export function SettingsRow({
  icon,
  tile,
  title,
  detail,
  detailLines = 2,
  detailTone = "muted",
  tone = "normal",
  onPress,
  toggle,
}: {
  icon?: IconName;
  /** A larger picture in place of the icon (a provider's logo). */
  tile?: ReactNode;
  title: string;
  detail?: string | null;
  detailLines?: number;
  detailTone?: "muted" | "attention";
  tone?: "normal" | "danger" | "action";
  onPress?: () => void;
  toggle?: { on: boolean; disabled?: boolean; onToggle: () => void };
}) {
  const color = tone === "danger" ? colors.danger : tone === "action" ? colors.link : colors.text;
  const text = (
    <>
      {icon ? <Icon name={icon} size={size.icon.md} color={colors.textMuted} /> : null}
      {tile}
      <View layout={{ flex: 1, gap: 2 }}>
        <Text {...typography.body} color={color} numberOfLines={2}>
          {title}
        </Text>
        {detail ? (
          <Text
            {...typography.footnote}
            color={detailTone === "attention" ? colors.attention : colors.textMuted}
            numberOfLines={detailLines}
          >
            {detail}
          </Text>
        ) : null}
      </View>
      {onPress && !toggle && tone === "normal" ? (
        <Icon name="chevronRight" size={size.icon.sm} color={colors.textFaint} />
      ) : null}
    </>
  );
  const layout = {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingVertical: space.md,
    minHeight: size.hitTarget,
  } as const;
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
      {onPress ? (
        <Pressable onPress={onPress} layout={layout}>
          {text}
        </Pressable>
      ) : (
        <View layout={layout}>{text}</View>
      )}
      {toggle ? <Toggle {...toggle} /> : null}
    </View>
  );
}

/** Loading and load failures, in place of the content. */
export function SettingsStatus({ failure }: { failure: string | null }) {
  return (
    <Text {...typography.callout} color={failure ? colors.danger : colors.textMuted}>
      {failure ?? "Loading…"}
    </Text>
  );
}
