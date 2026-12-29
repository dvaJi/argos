import { useEffect, useMemo, useRef } from "react";
import type { ReactNode } from "react";
import {
  AnimationCurve,
  GestureRecognizerState,
  LongPressGestureRecognizer,
  TapGestureRecognizer,
  Text,
  View,
} from "nitro-ui-renderer";
import type { ViewProps } from "nitro-ui-renderer";
import { haptic } from "../lib/device";
import { colors, motion, radius, size, space, typography } from "./theme";

type PressableProps = Omit<ViewProps, "gestureRecognizers" | "children"> & {
  onPress: () => void;
  /** Called when the press is held (half a second). The release that ends it is not a tap. */
  onLongPress?: () => void;
  disabled?: boolean;
  /** False for surfaces that aren't buttons themselves (a message bubble, the layer behind a sheet). */
  dims?: boolean;
  children: ReactNode;
};

/** How long after a long press ends a tap still counts as its release. */
const RELEASE_GRACE_MS = 400;

/** The dim waits this long (seconds), so a scroll that starts on a row doesn't flash it. */
const DIM_DELAY = 0.05;
const DIMMED_OPACITY = 0.55;

/** Dims the view while a finger is on it. It never competes with taps, holds or scrolling. */
function createDimmer(isEnabled: () => boolean): LongPressGestureRecognizer {
  const dimmer = new LongPressGestureRecognizer();
  dimmer.minimumPressDuration = DIM_DELAY;
  dimmer.shouldRecognizeSimultaneouslyWith = () => true;
  dimmer.onLongPress = ({ state }, view) => {
    const began = state === GestureRecognizerState.Began;
    if (began ? !isEnabled() : state !== GestureRecognizerState.Ended && state !== GestureRecognizerState.Cancelled) {
      return;
    }
    view
      .animate(began ? motion.press : motion.fast, AnimationCurve.EaseOut, () => {
        view.opacity = began ? DIMMED_OPACITY : 1;
      })
      .startAnimation();
  };
  return dimmer;
}

/** NitroUI has no Button: a View with a tap recognizer that always calls the latest handler. */
export function Pressable({
  onPress,
  onLongPress,
  disabled = false,
  dims = true,
  children,
  ...viewProps
}: PressableProps) {
  const handler = useRef(onPress);
  const longHandler = useRef(onLongPress);
  const enabled = useRef(!disabled);
  const ignoreTapsUntil = useRef(0);
  useEffect(() => {
    handler.current = onPress;
    longHandler.current = onLongPress;
    enabled.current = !disabled;
  });
  const holdable = onLongPress !== undefined;
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      if (enabled.current && Date.now() >= ignoreTapsUntil.current) {
        handler.current();
      }
    };
    const feedback = dims ? [createDimmer(() => enabled.current)] : [];
    if (!holdable) {
      return [tap, ...feedback];
    }
    const hold = new LongPressGestureRecognizer();
    hold.onLongPress = ({ state }) => {
      if (state === GestureRecognizerState.Began && enabled.current) {
        // Swallow the tap some platforms report when the held finger lifts.
        ignoreTapsUntil.current = Number.POSITIVE_INFINITY;
        haptic("hold");
        longHandler.current?.();
      } else if (state === GestureRecognizerState.Ended || state === GestureRecognizerState.Cancelled) {
        ignoreTapsUntil.current = Date.now() + RELEASE_GRACE_MS;
      }
    };
    return [tap, hold, ...feedback];
  }, [holdable, dims]);
  return (
    <View {...viewProps} gestureRecognizers={gestures}>
      {children}
    </View>
  );
}

type ButtonProps = {
  label: string;
  onPress: () => void;
  variant?: "primary" | "quiet";
  disabled?: boolean;
};

export function Button({ label, onPress, variant = "primary", disabled = false }: ButtonProps) {
  const primary = variant === "primary";
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      layout={{
        height: size.button,
        justifyContent: "center",
        alignItems: "center",
        paddingHorizontal: space.xl,
      }}
      style={{
        cornerRadius: radius.md,
        background: primary ? (disabled ? colors.surfaceRaised : colors.accent) : "transparent",
      }}
    >
      <Text
        {...typography.body}
        fontWeight="semibold"
        color={primary ? (disabled ? colors.textFaint : colors.accentText) : colors.textMuted}
        // Full width: a box measured to fit the text can round down and wrap its last word.
        textAlign="center"
        layout={{ alignSelf: "stretch" }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
