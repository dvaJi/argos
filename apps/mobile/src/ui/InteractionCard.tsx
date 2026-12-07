import { useState } from "react";
import { Linking } from "nitro-ui-core";
import { ScrollView, ScrollViewContent, Text, TextInput, View } from "nitro-ui-renderer";
import type { Interaction } from "../lib/chatModel";
import { buildContent, invalidFields, missingFields } from "../lib/elicitation";
import type { Elicitation, ElicitationField, ElicitationValue } from "../lib/elicitation";
import type { InteractionResponse } from "../lib/useArgosChat";
import { Pressable } from "./Pressable";
import { colors, radius, size, space, typography } from "./theme";

type Props = {
  interaction: Interaction;
  onRespond: (response: InteractionResponse) => void;
};

const RESOLVED_LABEL: Record<Interaction["state"], string> = {
  pending: "Waiting",
  granted: "Allowed",
  denied: "Declined",
  answered: "Answered",
  expired: "No longer waiting",
};

const KIND_LABEL: Record<Interaction["kind"], string> = {
  permission: "APPROVAL NEEDED",
  question: "QUESTION",
  elicitation: "INPUT NEEDED",
};

function titleOf(interaction: Interaction): string {
  if (interaction.kind === "permission") {
    return interaction.toolName || "Tool";
  }
  if (interaction.kind === "question") {
    return interaction.question ?? "The agent has a question";
  }
  return interaction.elicitation?.title ?? interaction.elicitation?.message ?? "The agent needs input";
}

/**
 * A permission request, question or input request from the agent, inside the message list.
 * Buttons answer inline; typed answers and forms go through the composer area (see
 * `ElicitationPanel`), because list cells are recycled and can't host text inputs.
 */
export function InteractionCard({ interaction, onRespond }: Props) {
  const pending = interaction.state === "pending";
  const title = titleOf(interaction);
  const message = interaction.elicitation?.message;
  const isPermission = interaction.kind === "permission";

  return (
    <View
      layout={{ padding: space.lg, gap: space.md, borderWidth: 1 }}
      style={{ cornerRadius: radius.lg, background: colors.surface, borderColor: colors.border }}
    >
      <View layout={{ gap: space.xs }}>
        <Text {...typography.caption} fontWeight="semibold" color={colors.textFaint}>
          {pending ? KIND_LABEL[interaction.kind] : RESOLVED_LABEL[interaction.state].toUpperCase()}
        </Text>
        <Text
          {...(isPermission ? typography.title : typography.headline)}
          fontWeight={isPermission ? "bold" : "semibold"}
          color={pending ? colors.text : colors.textMuted}
        >
          {title}
        </Text>
        {interaction.detail ? (
          <Text {...typography.subhead} color={colors.textMuted} numberOfLines={pending ? 6 : 2}>
            {interaction.detail}
          </Text>
        ) : null}
        {message && message !== title ? (
          <Text {...typography.subhead} color={colors.textMuted}>
            {message}
          </Text>
        ) : null}
      </View>

      {!pending ? null : isPermission ? (
        <View layout={{ gap: space.sm }}>
          <ChoiceButton
            label="Allow once"
            tone="primary"
            onPress={() => onRespond({ kind: "permission", granted: true })}
          />
          <ChoiceButton
            label="Decline"
            tone="danger"
            onPress={() => onRespond({ kind: "permission", granted: false })}
          />
        </View>
      ) : interaction.kind === "question" ? (
        <View layout={{ gap: space.sm }}>
          {interaction.options.map((option) => (
            <ChoiceButton
              key={option}
              label={option}
              onPress={() => onRespond({ kind: "question_option", optionLabel: option })}
            />
          ))}
          {interaction.allowCustom ? (
            <Text {...typography.subhead} color={colors.textFaint}>
              {interaction.options.length > 0 ? "Or type your own answer below." : "Type your answer below."}
            </Text>
          ) : interaction.options.length === 0 ? (
            <Text {...typography.subhead} color={colors.textFaint}>
              Answer this one in Argos on your computer.
            </Text>
          ) : null}
        </View>
      ) : (
        <Text {...typography.subhead} color={colors.textFaint}>
          {interaction.elicitation ? "Answer below." : "Answer this one in Argos on your computer."}
        </Text>
      )}
    </View>
  );
}

/** The open form or link of a pending input request, docked above the composer. */
export function ElicitationPanel({
  elicitation,
  onRespond,
}: {
  elicitation: Elicitation;
  onRespond: (response: InteractionResponse) => void;
}) {
  return (
    <View
      layout={{ marginHorizontal: space.md, marginBottom: space.sm, padding: space.lg, gap: space.md, borderWidth: 1 }}
      style={{ cornerRadius: radius.lg, background: colors.surface, borderColor: colors.border }}
    >
      <Text {...typography.caption} fontWeight="semibold" color={colors.textFaint}>
        INPUT NEEDED
      </Text>
      <Text {...typography.headline} fontWeight="semibold" color={colors.text}>
        {elicitation.title ?? elicitation.message ?? "The agent needs input"}
      </Text>
      {elicitation.mode === "url" ? (
        <UrlBody url={elicitation.url} onRespond={onRespond} />
      ) : (
        <FormBody fields={elicitation.fields} onRespond={onRespond} />
      )}
    </View>
  );
}

function UrlBody({ url, onRespond }: { url: string; onRespond: (response: InteractionResponse) => void }) {
  return (
    <View layout={{ gap: space.md }}>
      {url ? (
        <Pressable
          onPress={() =>
            void Linking.openURL(url).catch((error: unknown) => console.warn("[elicitation] openURL failed", error))
          }
          layout={{ padding: space.md }}
          style={{ cornerRadius: radius.sm, background: colors.surfaceRaised }}
        >
          <Text {...typography.subhead} color={colors.link} numberOfLines={3}>
            {url}
          </Text>
        </Pressable>
      ) : null}
      <View layout={{ flexDirection: "row", gap: space.sm }}>
        <ChoiceButton
          label="Decline"
          tone="danger"
          onPress={() => onRespond({ kind: "elicitation", action: "decline" })}
        />
        <ChoiceButton
          label="Mark complete"
          primary
          onPress={() => onRespond({ kind: "elicitation", action: "accept" })}
        />
      </View>
    </View>
  );
}

function FormBody({
  fields,
  onRespond,
}: {
  fields: Array<ElicitationField>;
  onRespond: (response: InteractionResponse) => void;
}) {
  const [values, setValues] = useState<Record<string, ElicitationValue>>({});
  const missing = missingFields(fields, values);
  const invalid = invalidFields(fields, values);
  const setValue = (key: string, value: ElicitationValue) => setValues((current) => ({ ...current, [key]: value }));

  return (
    <View layout={{ gap: space.md }}>
      {fields.length > 0 ? (
        <ScrollView layout={{ maxHeight: 280 }}>
          <ScrollViewContent layout={{ gap: space.md }}>
            {fields.map((field) => (
              <FieldInput
                key={field.key}
                field={field}
                value={values[field.key]}
                onChange={(value) => setValue(field.key, value)}
              />
            ))}
          </ScrollViewContent>
        </ScrollView>
      ) : null}
      {missing.length > 0 ? (
        <Text {...typography.footnote} color={colors.textFaint} numberOfLines={2}>
          Required: {missing.join(", ")}
        </Text>
      ) : null}
      {invalid.length > 0 ? (
        <Text {...typography.footnote} color={colors.danger} numberOfLines={2}>
          Not a number: {invalid.join(", ")}
        </Text>
      ) : null}
      <View layout={{ flexDirection: "row", gap: space.sm }}>
        <ChoiceButton
          label="Decline"
          tone="danger"
          onPress={() => onRespond({ kind: "elicitation", action: "decline" })}
        />
        <ChoiceButton
          label="Submit"
          primary
          disabled={missing.length > 0 || invalid.length > 0}
          onPress={() => onRespond({ kind: "elicitation", action: "accept", content: buildContent(fields, values) })}
        />
      </View>
    </View>
  );
}

function FieldInput({
  field,
  value,
  onChange,
}: {
  field: ElicitationField;
  value: ElicitationValue | undefined;
  onChange: (value: ElicitationValue) => void;
}) {
  const label = field.required ? `${field.label} *` : field.label;
  let control;
  if (field.kind === "boolean") {
    control = (
      <View layout={{ flexDirection: "row", gap: space.sm }}>
        <Chip label="Yes" active={value === true} onPress={() => onChange(true)} />
        <Chip label="No" active={value === false} onPress={() => onChange(false)} />
      </View>
    );
  } else if (field.kind === "choice" || field.kind === "multi_choice") {
    const selected = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
    const selectedSet = new Set(selected);
    control = (
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
        {field.options.map((option) => {
          const active = selectedSet.has(option.value);
          return (
            <Chip
              key={option.value}
              label={option.label}
              active={active}
              onPress={() =>
                field.kind === "choice"
                  ? onChange(option.value)
                  : onChange(active ? selected.filter((item) => item !== option.value) : [...selected, option.value])
              }
            />
          );
        })}
      </View>
    );
  } else {
    const placeholder =
      field.kind === "list"
        ? "Comma-separated values"
        : field.kind === "number" || field.kind === "integer"
          ? "A number"
          : "";
    control = (
      <View
        layout={{ height: size.hitTarget, paddingHorizontal: space.md, justifyContent: "center" }}
        style={{ cornerRadius: radius.sm, background: colors.background }}
      >
        <TextInput
          defaultValue={typeof value === "string" ? value : ""}
          placeholder={placeholder}
          onTextChanged={(change) => onChange(change.text)}
          layout={{ height: size.hitTarget - 2 }}
        />
      </View>
    );
  }
  return (
    <View layout={{ gap: space.xs }}>
      <Text {...typography.subhead} fontWeight="medium" color={colors.text}>
        {label}
      </Text>
      {field.description ? (
        <Text {...typography.footnote} color={colors.textFaint}>
          {field.description}
        </Text>
      ) : null}
      {control}
    </View>
  );
}

function Chip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      layout={{ paddingHorizontal: space.md, paddingVertical: space.sm, borderWidth: 1 }}
      style={{
        cornerRadius: radius.pill,
        background: active ? colors.accent : colors.surfaceRaised,
        borderColor: active ? colors.accent : colors.border,
      }}
    >
      <Text {...typography.subhead} color={active ? colors.accentText : colors.text}>
        {label}
      </Text>
    </Pressable>
  );
}

function ChoiceButton({
  label,
  tone = "neutral",
  primary = false,
  disabled = false,
  onPress,
}: {
  label: string;
  tone?: "primary" | "neutral" | "danger";
  /** Shorthand for `tone="primary"`, used by the form and link panels. */
  primary?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const kind = primary ? "primary" : tone;
  const background = disabled
    ? colors.surfaceRaised
    : kind === "primary"
      ? colors.accent
      : kind === "danger"
        ? colors.dangerSurface
        : colors.surfaceRaised;
  const color = disabled
    ? colors.textFaint
    : kind === "primary"
      ? colors.accentText
      : kind === "danger"
        ? colors.danger
        : colors.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      layout={{
        flexGrow: 1,
        height: size.control,
        justifyContent: "center",
        alignItems: "center",
        paddingHorizontal: space.lg,
      }}
      style={{ cornerRadius: radius.md, background }}
    >
      <Text {...typography.callout} fontWeight="semibold" color={color} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}
