import { View } from "nitro-ui-renderer";
import { haptic } from "../lib/device";
import { Pressable } from "./Pressable";
import { colors, radius, size } from "./theme";

/** An on/off switch. */
export function Toggle({ on, disabled = false, onToggle }: { on: boolean; disabled?: boolean; onToggle: () => void }) {
  return (
    <Pressable
      onPress={() => {
        haptic("select");
        onToggle();
      }}
      disabled={disabled}
      layout={{
        width: size.toggle.width,
        height: size.toggle.height,
        padding: (size.toggle.height - size.toggle.knob) / 2,
        alignItems: on ? "flex-end" : "flex-start",
      }}
      style={{ cornerRadius: radius.pill, background: on ? colors.accent : colors.surfaceRaised }}
    >
      <View
        layout={{ width: size.toggle.knob, height: size.toggle.knob }}
        style={{ cornerRadius: radius.pill, background: colors.text }}
      />
    </Pressable>
  );
}
