import { Text, TextInput, View } from "nitro-ui-renderer";
import type { Ref } from "react";
import type { TextInputRef } from "nitro-ui-renderer";
import { colors, radius, size, space, typography } from "./theme";

/**
 * A labeled input, one line unless `multiline`. Uncontrolled like NitroUI's TextInput: set text from code
 * through `inputRef`. Light field because NitroUI 0.3 draws Android input text in black.
 */
export function Field({
  label,
  placeholder = "",
  defaultValue = "",
  hint,
  multiline = false,
  inputRef,
  onChange,
}: {
  label: string;
  placeholder?: string;
  defaultValue?: string;
  hint?: string | null;
  /** Grows with its text, up to a limit. */
  multiline?: boolean;
  inputRef?: Ref<TextInputRef>;
  onChange: (text: string) => void;
}) {
  return (
    <View layout={{ gap: space.sm }}>
      <Text {...typography.subhead} fontWeight="medium" color={colors.textMuted}>
        {label}
      </Text>
      <View
        layout={{
          minHeight: size.field,
          paddingHorizontal: space.lg,
          paddingVertical: multiline ? space.sm : 0,
          justifyContent: "center",
          borderWidth: 1,
        }}
        style={{ cornerRadius: radius.md, background: colors.inputField, borderColor: colors.border }}
      >
        <TextInput
          ref={inputRef}
          multiline={multiline}
          defaultValue={defaultValue}
          placeholder={placeholder}
          onTextChanged={(change) => onChange(change.text)}
          layout={
            multiline
              ? { height: undefined, minHeight: size.fieldText.min, maxHeight: size.fieldText.max }
              : { height: size.field - 2 }
          }
        />
      </View>
      {hint ? (
        <Text {...typography.footnote} color={colors.textFaint}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}
