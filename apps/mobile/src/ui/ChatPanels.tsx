// Panels that dock above the chat composer: the plan waiting for approval, messages queued
// for after the running turn, and short notices (an undone turn, with Redo).
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import type { SessionPlan } from "../lib/agentMode";
import type { QueuedMessage } from "../lib/pendingInputs";
import { Icon } from "./Icon";
import type { IconName } from "./Icon";
import { Pressable } from "./Pressable";
import { Pill } from "./ScreenHeader";
import { colors, radius, size, space, typography } from "./theme";

const PANEL_LAYOUT = { marginHorizontal: space.md, marginBottom: space.sm, padding: space.md, gap: space.sm } as const;

export function PlanCard({
  plan,
  state,
  onApprove,
  onRevise,
}: {
  plan: SessionPlan;
  state: "pending" | "revising";
  onApprove: (how: "auto" | "manual") => Promise<void>;
  onRevise: () => void;
}) {
  const [open, setOpen] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const revising = state === "revising";

  async function approve(how: "auto" | "manual") {
    setWorking(true);
    setError(null);
    try {
      await onApprove(how);
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Couldn't approve the plan.");
    }
    setWorking(false);
  }

  const steps = `${plan.steps.length} ${plan.steps.length === 1 ? "step" : "steps"}`;
  return (
    <View layout={{ ...PANEL_LAYOUT, borderWidth: 1 }} style={panelStyle(colors.accent)}>
      <Pressable
        onPress={() => setOpen((value) => !value)}
        disabled={revising}
        layout={{ flexDirection: "row", alignItems: "center", gap: space.sm }}
      >
        <Icon name="listChecks" size={size.icon.sm} color={colors.link} />
        <View layout={{ flex: 1 }}>
          <Text {...typography.callout} fontWeight="semibold" color={colors.text}>
            {revising ? "Revising plan…" : "Plan ready for approval"}
          </Text>
          <Text {...typography.footnote} color={colors.textMuted} numberOfLines={open ? 4 : 1}>
            {plan.revision > 1 ? `${steps} · revision ${plan.revision}` : steps}
            {plan.objective ? ` · ${plan.objective}` : ""}
          </Text>
        </View>
        {revising ? null : (
          <Icon name={open ? "chevronDown" : "chevronRight"} size={size.icon.sm} color={colors.textMuted} />
        )}
      </Pressable>
      {open && !revising ? (
        <View layout={{ gap: space.xs }}>
          {plan.steps.map((step, index) => (
            <View key={index} layout={{ flexDirection: "row", gap: space.sm }}>
              <Text {...typography.footnote} fontWeight="semibold" color={colors.textFaint}>
                {`${index + 1}.`}
              </Text>
              <Text {...typography.footnote} color={colors.text} layout={{ flex: 1 }}>
                {step}
              </Text>
            </View>
          ))}
          {plan.files.length > 0 ? (
            <Text {...typography.caption} color={colors.textFaint} numberOfLines={3}>
              {`Files: ${plan.files.join(", ")}`}
            </Text>
          ) : null}
          {plan.risks.length > 0 ? (
            <Text {...typography.caption} color={colors.attention} numberOfLines={3}>
              {`Risks: ${plan.risks.join("; ")}`}
            </Text>
          ) : null}
        </View>
      ) : null}
      {error ? (
        <Text {...typography.footnote} color={colors.danger}>
          {error}
        </Text>
      ) : null}
      {revising ? null : (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
          <Pill
            label={working ? "Approving…" : "Approve"}
            active
            disabled={working}
            onPress={() => void approve("auto")}
          />
          <Pill label="Approve, ask first" disabled={working} onPress={() => void approve("manual")} />
          <Pill label="Revise" disabled={working} onPress={onRevise} />
        </View>
      )}
    </View>
  );
}

export function QueuePanel({
  items,
  onSendNow,
  onRemove,
}: {
  items: Array<QueuedMessage>;
  onSendNow: (itemId: string) => void;
  onRemove: (itemId: string) => void;
}) {
  if (items.length === 0) {
    return null;
  }
  return (
    <View layout={{ ...PANEL_LAYOUT, borderWidth: 1 }} style={panelStyle(colors.border)}>
      <Text {...typography.caption} fontWeight="semibold" color={colors.textFaint}>
        {items.length === 1 ? "QUEUED · RUNS AFTER THIS TURN" : `${items.length} QUEUED · RUN IN ORDER`}
      </Text>
      {items.map((item) => (
        <View key={item.id} layout={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
          <Text {...typography.subhead} color={colors.text} numberOfLines={2} layout={{ flex: 1 }}>
            {item.text}
          </Text>
          <Pill label="Send now" onPress={() => onSendNow(item.id)} />
          <SmallIconButton icon="close" onPress={() => onRemove(item.id)} />
        </View>
      ))}
    </View>
  );
}

/** One line of news about the chat, with an optional action (Redo) and a close button. */
export function Notice({
  text,
  actionLabel,
  onAction,
  onDismiss,
}: {
  text: string;
  actionLabel?: string;
  onAction?: () => void;
  onDismiss: () => void;
}) {
  return (
    <View
      layout={{ ...PANEL_LAYOUT, flexDirection: "row", alignItems: "center", borderWidth: 1 }}
      style={panelStyle(colors.border)}
    >
      <Text {...typography.subhead} color={colors.text} layout={{ flex: 1 }}>
        {text}
      </Text>
      {actionLabel && onAction ? <Pill label={actionLabel} onPress={onAction} /> : null}
      <SmallIconButton icon="close" onPress={onDismiss} />
    </View>
  );
}

function SmallIconButton({ icon, onPress }: { icon: IconName; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      layout={{ width: size.hitTarget - 8, height: size.hitTarget - 8, justifyContent: "center", alignItems: "center" }}
    >
      <Icon name={icon} size={size.icon.sm} color={colors.textMuted} />
    </Pressable>
  );
}

function panelStyle(borderColor: string) {
  return { cornerRadius: radius.md, background: colors.surface, borderColor };
}
