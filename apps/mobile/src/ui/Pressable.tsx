import { useEffect, useMemo, useRef } from "react";
import type { ReactNode } from "react";
import { TapGestureRecognizer, Text, View } from "nitro-ui-renderer";
import type { ViewProps } from "nitro-ui-renderer";
import { colors, radius, size, space, typography } from "./theme";

type PressableProps = Omit<ViewProps, "gestureRecognizers" | "children"> & {
  onPress: () => void;
  disabled?: boolean;
  children: ReactNode;
};

/** NitroUI has no Button: a View with a tap recognizer that always calls the latest handler. */
export function Pressable({ onPress, disabled = false, children, ...viewProps }: PressableProps) {
  const handler = useRef(onPress);
  const enabled = useRef(!disabled);
  useEffect(() => {
    handler.current = onPress;
    enabled.current = !disabled;
  });
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      if (enabled.current) {
        handler.current();
      }
    };
    return [tap];
  }, []);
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
      >
        {label}
      </Text>
    </Pressable>
  );
}
