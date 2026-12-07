import { Text, View } from "nitro-ui-renderer";
import { toolSummary } from "../lib/chatModel";
import type { ChatMessage, Interaction, ToolCall, ToolCategory } from "../lib/chatModel";
import type { InteractionResponse } from "../lib/useArgosChat";
import { Icon } from "./Icon";
import type { IconName } from "./Icon";
import { InteractionCard } from "./InteractionCard";
import { Markdown } from "./Markdown";
import { Pressable } from "./Pressable";
import { colors, radius, size, space, typography } from "./theme";

const CATEGORY_ICON: Record<ToolCategory, IconName> = {
  read: "eye",
  edit: "pencil",
  command: "terminal",
  search: "search",
  web: "globe",
  other: "wrench",
};

/** "11:08 PM", formatted by hand: Hermes on Android has uneven `Intl` support. */
export function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours % 12 || 12}:${minutes} ${hours < 12 ? "AM" : "PM"}`;
}

/** Stable key of a tool group: its first call's id, which survives restores re-splitting parts. */
export const toolGroupKey = (tools: Array<ToolCall>, partIndex: number) => tools[0]?.id || `#${partIndex}`;

export function MessageRow({
  message,
  expanded,
  onToggleGroup,
  onRespond,
  onActions,
}: {
  message: ChatMessage;
  /** Keys (`toolGroupKey`) of this message's open tool groups. Kept by the screen: list cells are recycled. */
  expanded: ReadonlyArray<string>;
  onToggleGroup: (groupKey: string) => void;
  onRespond: (interaction: Interaction, response: InteractionResponse) => void;
  /** Opens this message's actions (retry, edit, fork); absent while a turn runs. */
  onActions?: () => void;
}) {
  if (message.role === "user") {
    return (
      <View
        layout={{ paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.xs, alignItems: "flex-end" }}
      >
        <Pressable
          onPress={noop}
          onLongPress={onActions}
          layout={{ maxWidth: "85%", paddingHorizontal: space.lg, paddingVertical: space.md }}
          style={{ cornerRadius: radius.lg, background: colors.userBubble }}
        >
          <Text {...typography.body} color={colors.text}>
            {message.text}
          </Text>
        </Pressable>
        {message.createdAt ? (
          <Text
            {...typography.caption}
            color={colors.textFaint}
            layout={{ marginTop: space.xs, marginRight: space.xs }}
          >
            {formatClock(message.createdAt)}
          </Text>
        ) : null}
      </View>
    );
  }

  const waiting = message.state === "streaming" && message.parts.length === 0;
  const openGroups = new Set(expanded);
  return (
    <View layout={{ paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.md }}>
      {waiting ? <ActivityLine text="Thinking…" /> : null}
      {message.parts.map((part, index) => {
        switch (part.kind) {
          case "markdown":
            return <Markdown key={index} text={part.text} />;
          case "activity":
            return <ActivityLine key={index} text={part.text} />;
          case "tools":
            return (
              <ToolGroup
                key={toolGroupKey(part.tools, index)}
                tools={part.tools}
                open={openGroups.has(toolGroupKey(part.tools, index))}
                onToggle={() => onToggleGroup(toolGroupKey(part.tools, index))}
              />
            );
          case "interaction":
            return (
              <InteractionCard
                key={part.interaction.toolCallId}
                interaction={part.interaction}
                onRespond={(response) => onRespond(part.interaction, response)}
              />
            );
          case "error":
            return (
              <Text {...typography.callout} key={index} color={colors.danger}>
                {part.text}
              </Text>
            );
        }
      })}
      {onActions && message.state !== "streaming" ? (
        <Pressable
          onPress={onActions}
          layout={{ flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: space.xs }}
        >
          <Icon name="more" size={size.icon.sm} color={colors.textFaint} />
          {message.createdAt ? (
            <Text {...typography.caption} color={colors.textFaint}>
              {formatClock(message.createdAt)}
            </Text>
          ) : null}
        </Pressable>
      ) : null}
    </View>
  );
}

function noop() {}

function ActivityLine({ text }: { text: string }) {
  return (
    <Text {...typography.subhead} color={colors.textFaint}>
      {text}
    </Text>
  );
}

/** A run of tool calls as one line ("Read 2 files"), opening into the individual calls. */
function ToolGroup({ tools, open, onToggle }: { tools: Array<ToolCall>; open: boolean; onToggle: () => void }) {
  const failed = tools.some((tool) => tool.failed);
  const lead = tools[0];
  return (
    <View layout={{ gap: space.sm }}>
      <Pressable
        onPress={onToggle}
        layout={{ flexDirection: "row", alignItems: "center", gap: space.sm, paddingVertical: 2 }}
      >
        <Icon name={CATEGORY_ICON[lead.category]} size={size.icon.sm} color={colors.textFaint} />
        <Text
          {...typography.subhead}
          color={failed ? colors.danger : colors.textMuted}
          numberOfLines={1}
          layout={{ flex: 1 }}
        >
          {toolSummary(tools)}
        </Text>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={size.icon.sm} color={colors.textFaint} />
      </Pressable>
      {open ? (
        <View
          layout={{ padding: space.md, gap: space.sm, marginLeft: space.xl }}
          style={{ cornerRadius: radius.sm, background: colors.surface }}
        >
          {tools.map((tool, index) => (
            <View key={index} layout={{ flexDirection: "row", gap: space.sm, alignItems: "flex-start" }}>
              <Icon name={CATEGORY_ICON[tool.category]} size={size.icon.xs} color={colors.textFaint} />
              <View layout={{ flex: 1, gap: 2 }}>
                <Text {...typography.footnote} color={tool.failed ? colors.danger : colors.text} numberOfLines={1}>
                  {tool.failed ? `${tool.name} (failed)` : tool.name}
                </Text>
                {tool.detail ? (
                  <Text {...typography.footnote} color={colors.codeText} numberOfLines={3}>
                    {tool.detail}
                  </Text>
                ) : null}
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
