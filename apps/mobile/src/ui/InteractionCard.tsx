import { Text, View } from "nitro-ui-renderer";
import type { Interaction } from "../lib/chatModel";
import type { InteractionResponse } from "../lib/useArgosChat";
import { Pressable } from "./Pressable";
import { colors, radius, space } from "./theme";

type Props = {
  interaction: Interaction;
  onRespond: (response: InteractionResponse) => void;
};

const RESOLVED_LABEL: Record<Interaction["state"], string> = {
  pending: "Waiting",
  granted: "Allowed",
  denied: "Denied",
  answered: "Answered",
  expired: "No longer waiting",
};

/** A permission request or question from the agent, answerable from the phone. */
export function InteractionCard({ interaction, onRespond }: Props) {
  const pending = interaction.state === "pending";
  const title =
    interaction.kind === "permission"
      ? `Allow ${interaction.toolName || "this tool"}?`
      : interaction.kind === "question"
        ? (interaction.question ?? "The agent has a question")
        : "The agent needs input";

  return (
    <View
      layout={{ padding: space.lg, gap: space.md, borderWidth: 1 }}
      style={{
        cornerRadius: radius.md,
        background: colors.surface,
        borderColor: pending ? colors.accent : colors.border,
      }}
    >
      <View layout={{ gap: space.xs }}>
        <Text fontSize={16} lineHeight={22} fontWeight="semibold" color={colors.text}>
          {title}
        </Text>
        {interaction.detail ? (
          <Text fontSize={14} lineHeight={20} color={colors.codeText} numberOfLines={3}>
            {interaction.detail}
          </Text>
        ) : null}
      </View>

      {!pending ? (
        <Text fontSize={14} color={interaction.state === "denied" ? colors.danger : colors.textMuted}>
          {RESOLVED_LABEL[interaction.state]}
        </Text>
      ) : interaction.kind === "permission" ? (
        <View layout={{ flexDirection: "row", gap: space.sm }}>
          <ChoiceButton label="Deny" onPress={() => onRespond({ kind: "permission", granted: false })} />
          <ChoiceButton label="Allow" primary onPress={() => onRespond({ kind: "permission", granted: true })} />
        </View>
      ) : interaction.kind === "question" && interaction.options.length > 0 ? (
        <View layout={{ gap: space.sm }}>
          {interaction.options.map((option) => (
            <ChoiceButton
              key={option}
              label={option}
              onPress={() => onRespond({ kind: "question_option", optionLabel: option })}
            />
          ))}
        </View>
      ) : (
        <Text fontSize={14} lineHeight={20} color={colors.textMuted}>
          Answer this one in Argos on your computer.
        </Text>
      )}
    </View>
  );
}

function ChoiceButton({ label, primary = false, onPress }: { label: string; primary?: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      layout={{
        flex: primary ? 1 : undefined,
        flexGrow: 1,
        height: 44,
        justifyContent: "center",
        alignItems: "center",
        paddingHorizontal: space.lg,
      }}
      style={{ cornerRadius: radius.sm, background: primary ? colors.accent : colors.surfaceRaised }}
    >
      <Text fontSize={15} fontWeight="semibold" color={primary ? colors.accentText : colors.text} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}
