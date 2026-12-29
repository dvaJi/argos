import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import {
  AnimationCurve,
  ScrollView,
  ScrollViewContent,
  Text,
  View,
  useKeyboardInset,
  useSafeAreaInsets,
} from "nitro-ui-renderer";
import type { ViewRef } from "nitro-ui-renderer";
import { Pressable } from "./Pressable";
import { colors, radius, size, space, typography } from "./theme";

export type SheetAction = {
  /** When labels can repeat. */
  key?: string;
  label: string;
  detail?: string | null;
  onPress: () => void;
  destructive?: boolean;
  selected?: boolean;
  disabled?: boolean;
};

const ENTER_SECONDS = 0.22;
/** How dark the layer behind the sheet gets. */
const SCRIM_OPACITY = 0.6;
/** Starting offset of the panel: below the screen edge on every phone. */
const ENTER_OFFSET = 600;
/** More actions than this scroll instead of growing the sheet past the screen. */
const MAX_UNSCROLLED = 6;

/**
 * A bottom sheet over the current screen: a dim layer that closes it on tap, and a panel of
 * actions (or custom content). NitroUI has no modal, so render it as the screen's last child,
 * only while open: it covers the screen with `position: absolute`.
 */
export function ActionSheet({
  title,
  message,
  actions = [],
  children,
  onClose,
}: {
  title?: string | null;
  message?: string | null;
  actions?: Array<SheetAction>;
  /** Custom content above the actions (a text field, a preview). */
  children?: ReactNode;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const scrim = useRef<ViewRef>(null);
  const panel = useRef<ViewRef>(null);

  // Slide the panel up and fade the dim layer in.
  useEffect(() => {
    const scrimView = scrim.current;
    const panelView = panel.current;
    if (!scrimView || !panelView) {
      return;
    }
    scrimView
      .animate(ENTER_SECONDS, AnimationCurve.EaseOut, () => {
        scrimView.opacity = SCRIM_OPACITY;
      })
      .startAnimation();
    panelView
      .animateSpring(ENTER_SECONDS + 0.1, 0.9, () => {
        panelView.setTranslation(0, 0, 0);
      })
      .startAnimation();
  }, []);

  const rows = actions.map((action) => <SheetRow key={action.key ?? action.label} action={action} />);

  return (
    <View layout={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, justifyContent: "flex-end" }}>
      <View
        ref={scrim}
        layout={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
        style={{ background: colors.scrim, opacity: 0 }}
      >
        <Pressable onPress={onClose} dims={false} layout={{ flex: 1 }}>
          <View />
        </Pressable>
      </View>
      <View
        ref={panel}
        layout={{
          paddingTop: space.md,
          paddingHorizontal: space.sm,
          paddingBottom: insets.bottom + keyboardInset + space.sm,
          gap: space.xs,
        }}
        style={{
          background: colors.surface,
          cornerRadius: radius.lg,
          maskedCorners: ["topLeft", "topRight"],
          translateY: ENTER_OFFSET,
        }}
      >
        <View
          layout={{ width: 36, height: 4, alignSelf: "center", marginBottom: space.sm }}
          style={{ background: colors.border, cornerRadius: radius.pill }}
        />
        {title || message ? (
          <View layout={{ paddingHorizontal: space.md, paddingBottom: space.sm, gap: space.xs }}>
            {title ? (
              <Text {...typography.headline} fontWeight="semibold" color={colors.text} numberOfLines={2}>
                {title}
              </Text>
            ) : null}
            {message ? (
              <Text {...typography.footnote} color={colors.textMuted}>
                {message}
              </Text>
            ) : null}
          </View>
        ) : null}
        {children ? <View layout={{ paddingHorizontal: space.md, paddingBottom: space.sm }}>{children}</View> : null}
        {actions.length > MAX_UNSCROLLED ? (
          <ScrollView layout={{ flex: 0, height: keyboardInset > 0 ? size.sheetList.typing : size.sheetList.full }}>
            <ScrollViewContent>{rows}</ScrollViewContent>
          </ScrollView>
        ) : (
          rows
        )}
        <SheetRow action={{ label: "Cancel", onPress: onClose }} quiet />
      </View>
    </View>
  );
}

function SheetRow({ action, quiet = false }: { action: SheetAction; quiet?: boolean }) {
  const color = action.disabled
    ? colors.textFaint
    : action.destructive
      ? colors.danger
      : quiet
        ? colors.textMuted
        : colors.text;
  return (
    <Pressable
      onPress={action.onPress}
      disabled={action.disabled}
      layout={{
        paddingHorizontal: space.md,
        paddingVertical: space.md,
        flexDirection: "row",
        alignItems: "center",
        gap: space.md,
      }}
      style={{ cornerRadius: radius.md, background: action.selected ? colors.surfaceRaised : "transparent" }}
    >
      <View layout={{ flex: 1, gap: 2 }}>
        <Text {...typography.body} fontWeight={action.selected ? "semibold" : "regular"} color={color}>
          {action.label}
        </Text>
        {action.detail ? (
          <Text {...typography.footnote} color={colors.textFaint}>
            {action.detail}
          </Text>
        ) : null}
      </View>
      {action.selected ? (
        // Not an icon: NitroUI loads images once they are on screen at a layout, and this
        // panel slides in from below without one.
        <View layout={{ width: 10, height: 10 }} style={{ cornerRadius: radius.pill, background: colors.accent }} />
      ) : null}
    </Pressable>
  );
}
