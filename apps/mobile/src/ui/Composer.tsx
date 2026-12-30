import type { ReactNode, Ref } from "react";
import { ScrollView, ScrollViewContent, Text, TextInput, View } from "nitro-ui-renderer";
import type { TextInputRef } from "nitro-ui-renderer";
import type { Photo } from "../lib/device";
import { haptic } from "../lib/device";
import { Icon } from "./Icon";
import type { IconName } from "./Icon";
import { Pressable } from "./Pressable";
import { colors, radius, size, space, typography } from "./theme";

/** What the round button does now. */
export type ComposerAction = "send" | "answer" | "redirect" | "queue" | "stop" | "idle";

/**
 * The message card of new and open chats: photos and text on top; attach, the chat's controls
 * (scrollable chips) and the round button below.
 */
export function Composer({
  inputRef,
  placeholder,
  onChangeText,
  photos,
  onRemovePhoto,
  onAttach,
  action,
  onAction,
  children,
}: {
  inputRef: Ref<TextInputRef>;
  placeholder: string;
  onChangeText: (text: string) => void;
  photos: Array<Photo>;
  onRemovePhoto: (id: number) => void;
  /** Null when this chat can't take photos now. */
  onAttach: (() => void) | null;
  action: ComposerAction;
  onAction: () => void;
  /** `ComposerChip`s. */
  children?: ReactNode;
}) {
  return (
    <View
      layout={{ padding: space.sm, gap: space.xs, borderWidth: 1 }}
      style={{ cornerRadius: radius.lg, background: colors.surface, borderColor: colors.border }}
    >
      {photos.length > 0 ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
          {photos.map((photo) => (
            <PhotoChip key={photo.id} photo={photo} onRemove={() => onRemovePhoto(photo.id)} />
          ))}
        </View>
      ) : null}
      <TextInput
        ref={inputRef}
        multiline
        defaultValue=""
        placeholder={placeholder}
        onTextChanged={(change) => onChangeText(change.text)}
        layout={{
          // No fixed height: the input follows its text between these two.
          height: undefined,
          minHeight: size.composerInput.min,
          maxHeight: size.composerInput.max,
          marginHorizontal: space.xs,
        }}
      />
      <View layout={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
        {onAttach ? (
          <Pressable
            onPress={onAttach}
            layout={{ width: size.chip, height: size.chip, alignItems: "center", justifyContent: "center" }}
            style={{ cornerRadius: radius.pill, background: colors.surfaceRaised }}
          >
            <Icon name="image" size={size.icon.sm} color={colors.textMuted} />
          </Pressable>
        ) : null}
        <ScrollView layout={{ flex: 1, flexDirection: "row" }} showsHorizontalScrollIndicator={false}>
          <ScrollViewContent
            layout={{ flexShrink: 0, flexDirection: "row", alignItems: "center", gap: space.xs, minHeight: size.chip }}
          >
            {children}
          </ScrollViewContent>
        </ScrollView>
        <ComposerButton action={action} onPress={onAction} />
      </View>
    </View>
  );
}

/** A control under the text: an icon, its current value, and a chevron when it opens a picker. */
export function ComposerChip({
  icon,
  label,
  onPress,
  opens = true,
  disabled = false,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  opens?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      layout={{
        height: size.chip,
        maxWidth: 220,
        flexDirection: "row",
        alignItems: "center",
        gap: space.xs + 2,
        paddingHorizontal: space.md,
        flexShrink: 0,
      }}
      style={{ cornerRadius: radius.pill, background: colors.surfaceRaised }}
    >
      <Icon name={icon} size={size.icon.xs} color={colors.textMuted} />
      <Text
        {...typography.footnote}
        fontWeight="medium"
        color={disabled ? colors.textFaint : colors.text}
        numberOfLines={1}
        layout={{ flexShrink: 1 }}
      >
        {label}
      </Text>
      {opens ? <Icon name="chevronDown" size={size.icon.xs} color={colors.textFaint} /> : null}
    </Pressable>
  );
}

function PhotoChip({ photo, onRemove }: { photo: Photo; onRemove: () => void }) {
  return (
    <View
      layout={{ flexDirection: "row", alignItems: "center", gap: space.xs, paddingLeft: space.md }}
      style={{ cornerRadius: radius.pill, background: colors.surfaceRaised }}
    >
      <Icon name="image" size={size.icon.xs} color={colors.textMuted} />
      <Text {...typography.footnote} color={colors.textMuted}>
        {`Photo · ${photo.width}×${photo.height}`}
      </Text>
      <Pressable
        onPress={onRemove}
        layout={{ width: size.chip, height: size.chip, alignItems: "center", justifyContent: "center" }}
      >
        <Icon name="close" size={size.icon.xs} color={colors.textMuted} />
      </Pressable>
    </View>
  );
}

/** Send (blue arrow), stop (red square) or a dimmed arrow when there is nothing to send. */
function ComposerButton({ action, onPress }: { action: ComposerAction; onPress: () => void }) {
  const stopping = action === "stop";
  const active = action !== "idle";
  return (
    <Pressable
      onPress={() => {
        haptic("select");
        onPress();
      }}
      disabled={!active}
      layout={{
        width: size.iconButton,
        height: size.iconButton,
        justifyContent: "center",
        alignItems: "center",
        flexShrink: 0,
      }}
      style={{
        cornerRadius: radius.pill,
        background: stopping ? colors.dangerSurface : active ? colors.accent : colors.surfaceRaised,
      }}
    >
      <Icon
        name={stopping ? "stop" : "arrowUp"}
        size={stopping ? size.icon.sm : size.icon.md}
        color={stopping ? colors.danger : active ? colors.accentText : colors.textFaint}
      />
    </Pressable>
  );
}
