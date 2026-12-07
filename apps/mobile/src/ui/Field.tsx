import { Text, TextInput, View } from "nitro-ui-renderer";
import type { Ref } from "react";
import type { TextInputRef } from "nitro-ui-renderer";
import { colors, radius, size, space, typography } from "./theme";

/**
 * A labeled single-line input. Uncontrolled like NitroUI's TextInput: set text from code
 * through `inputRef`. Light field because NitroUI 0.3 draws Android input text in black.
 */
export function Field({
  label,
  placeholder = "",
  defaultValue = "",
  hint,
  inputRef,
  onChange,
}: {
  label: string;
  placeholder?: string;
  defaultValue?: string;
  hint?: string | null;
  inputRef?: Ref<TextInputRef>;
  onChange: (text: string) => void;
}) {
  return (
    <View layout={{ gap: space.sm }}>
      <Text {...typography.subhead} fontWeight="medium" color={colors.textMuted}>
        {label}
      </Text>
      <View
        layout={{ height: size.field, paddingHorizontal: space.lg, justifyContent: "center", borderWidth: 1 }}
        style={{ cornerRadius: radius.md, background: colors.inputField, borderColor: colors.inputField }}
      >
        <TextInput
          ref={inputRef}
          defaultValue={defaultValue}
          placeholder={placeholder}
          onTextChanged={(change) => onChange(change.text)}
          layout={{ height: size.field - 2 }}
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
