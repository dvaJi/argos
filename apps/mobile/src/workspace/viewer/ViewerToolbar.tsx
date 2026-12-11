import type { ReactNode } from "react";
import { View } from "nitro-ui-renderer";
import { Pill } from "../../ui/ScreenHeader";
import { space } from "../../ui/theme";

export type ViewMode = "preview" | "source";

/** Preview/Source switch shared by artifact and future file viewers. */
export function ViewerToolbar({
  mode,
  onChange,
  previewAvailable,
  children,
}: {
  mode: ViewMode;
  onChange: (mode: ViewMode) => void;
  previewAvailable: boolean;
  children?: ReactNode;
}) {
  return (
    <View
      layout={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: space.sm,
        paddingHorizontal: space.lg,
        paddingBottom: space.sm,
      }}
    >
      {previewAvailable ? (
        <Pill label="Preview" active={mode === "preview"} onPress={() => onChange("preview")} />
      ) : null}
      <Pill label="Source" active={mode === "source"} onPress={() => onChange("source")} />
      {children}
    </View>
  );
}
