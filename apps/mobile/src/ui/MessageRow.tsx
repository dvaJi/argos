import { useEffect, useRef, useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import type { ViewRef } from "nitro-ui-renderer";
import type { Artifact } from "../lib/artifacts";
import { partKeys, runningTool, toolSummary } from "../lib/chatModel";
import type { ChatMessage, Interaction, MessagePart, ToolCall, ToolCategory } from "../lib/chatModel";
import type { InteractionResponse } from "../lib/useArgosChat";
import { ArtifactCard } from "./ArtifactCard";
import { Icon } from "./Icon";
import type { IconName } from "./Icon";
import { Arrive } from "./Arrive";
import { InteractionCard } from "./InteractionCard";
import { Markdown } from "./Markdown";
import { Pressable } from "./Pressable";
import { Pulse } from "./Pulse";
import { colors, motion, radius, size, space, typography } from "./theme";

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

/** A message sent from this phone moments ago (not yet stored): its bubble animates in. */
const FRESH_MS = 2000;
const isJustSent = (message: ChatMessage) =>
  message.id.startsWith("local-") && message.createdAt !== null && Date.now() - message.createdAt < FRESH_MS;

/** Stable key of a tool group: its first call's id, which survives restores re-splitting parts. */
export const toolGroupKey = (tools: Array<ToolCall>, partIndex: number) => tools[0]?.id || `#${partIndex}`;

export function MessageRow({
  message,
  expanded,
  onToggleGroup,
  onRespond,
  onOpenArtifact,
  onActions,
}: {
  message: ChatMessage;
  /** Keys (`toolGroupKey`) of this message's open tool groups. Kept by the screen: list cells are recycled. */
  expanded: ReadonlyArray<string>;
  onToggleGroup: (groupKey: string) => void;
  onRespond: (interaction: Interaction, response: InteractionResponse) => void;
  /** Opens an artifact in the full-screen Workspace. */
  onOpenArtifact: (artifact: Artifact) => void;
  /** Opens this message's actions (retry, edit, fork); absent while a turn runs. */
  onActions?: () => void;
}) {
  if (message.role === "user") {
    return (
      <Arrive key={message.id} animate={isJustSent(message)}>
        <View
          layout={{
            paddingHorizontal: space.lg,
            paddingTop: space.md,
            paddingBottom: space.xs,
            alignItems: "flex-end",
          }}
        >
          <Pressable
            onPress={noop}
            dims={onActions !== undefined}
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
      </Arrive>
    );
  }

  // Parts that appear while the turn streams fade in; a finished or restored message renders still.
  const live = message.state === "streaming";
  // Before anything streams, a "Thinking…" line stands in. It shares its key with the first
  // activity part, so a reasoning block taking over doesn't fade the same line in twice.
  const shown: Array<MessagePart> =
    live && message.parts.length === 0 ? [{ kind: "activity", text: "Thinking…" }] : message.parts;
  const openGroups = new Set(expanded);
  const keys = partKeys(shown);

  function renderPart(part: MessagePart, index: number, isLiveTail: boolean) {
    switch (part.kind) {
      case "markdown":
        return <Markdown text={part.text} />;
      case "activity":
        return (
          <Pulse active={isLiveTail}>
            <ActivityLine text={part.text} live={isLiveTail} />
          </Pulse>
        );
      case "tools":
        return (
          <ToolGroup
            tools={part.tools}
            isLiveTail={isLiveTail}
            open={openGroups.has(toolGroupKey(part.tools, index))}
            onToggle={() => onToggleGroup(toolGroupKey(part.tools, index))}
          />
        );
      case "interaction":
        return (
          <InteractionCard
            interaction={part.interaction}
            onRespond={(response) => onRespond(part.interaction, response)}
          />
        );
      case "artifact":
        return <ArtifactCard artifact={part.artifact} onPress={() => onOpenArtifact(part.artifact)} />;
      case "error":
        return (
          <Text {...typography.callout} color={colors.danger}>
            {part.text}
          </Text>
        );
    }
  }
  return (
    <View layout={{ paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.md }}>
      {shown.map((part, index) => (
        <Arrive key={`${message.id}:${keys[index]}`} animate={live}>
          {renderPart(part, index, live && index === shown.length - 1)}
        </Arrive>
      ))}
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

function ActivityLine({ text, live }: { text: string; live: boolean }) {
  return (
    <Text {...typography.subhead} color={live ? colors.textMuted : colors.textFaint}>
      {text}
    </Text>
  );
}

/**
 * A run of tool calls as one line ("Read 2 files"), opening into the individual calls.
 * While the turn works in it, the current call's command or path shows underneath, like the
 * desktop summary line.
 */
function ToolGroup({
  tools,
  isLiveTail,
  open,
  onToggle,
}: {
  tools: Array<ToolCall>;
  /** The newest part of a streaming turn: keeps a detail line so calls finishing don't reflow it. */
  isLiveTail: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const failed = tools.some((tool) => tool.failed);
  const lead = tools[0];
  const active = isLiveTail ? (runningTool(tools) ?? tools.at(-1)) : runningTool(tools);
  // Only a tap animates the panel open; a cell that binds already open (scrolling back) shows it still.
  const [toggledHere, setToggledHere] = useState(false);
  return (
    <View layout={{ gap: space.sm }}>
      <Pressable
        onPress={() => {
          setToggledHere(true);
          onToggle();
        }}
        layout={{ flexDirection: "row", alignItems: "center", gap: space.sm, paddingVertical: 2 }}
      >
        <Icon name={CATEGORY_ICON[lead.category]} size={size.icon.sm} color={colors.textFaint} />
        <View layout={{ flex: 1, gap: 2 }}>
          <Text {...typography.subhead} color={failed ? colors.danger : colors.textMuted} numberOfLines={1}>
            {toolSummary(tools)}
          </Text>
          {active?.detail && active.detail !== toolSummary(tools) ? (
            <Text {...typography.footnote} color={colors.textFaint} numberOfLines={1}>
              {active.detail}
            </Text>
          ) : null}
        </View>
        <Chevron open={open} />
      </Pressable>
      {open ? (
        <Arrive animate={toggledHere}>
          <View
            layout={{ padding: space.md, gap: space.sm, marginLeft: space.xl }}
            style={{ cornerRadius: radius.sm, background: colors.surface }}
          >
            {tools.map((tool, index) => (
              <View key={index} layout={{ flexDirection: "row", gap: space.sm, alignItems: "flex-start" }}>
                <Icon name={CATEGORY_ICON[tool.category]} size={size.icon.xs} color={colors.textFaint} />
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text {...typography.footnote} color={tool.failed ? colors.danger : colors.text} numberOfLines={1}>
                    {tool.failed ? `${tool.name} (failed)` : tool.running ? `${tool.name} (running)` : tool.name}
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
        </Arrive>
      ) : null}
    </View>
  );
}

/** A right chevron that turns down when open; it turns smoothly after mount and binds still. */
function Chevron({ open }: { open: boolean }) {
  const ref = useRef<ViewRef>(null);
  const mounted = useRef(false);
  useEffect(() => {
    const view = ref.current;
    if (!view) {
      return;
    }
    // Rotation has no style prop: set the starting angle directly, without animating.
    if (!mounted.current) {
      mounted.current = true;
      view.setRotation(open ? 90 : 0);
      return;
    }
    view
      .animateSpring(motion.base, 1, () => {
        view.setRotation(open ? 90 : 0);
      })
      .startAnimation();
  }, [open]);
  return (
    <View ref={ref}>
      <Icon name="chevronRight" size={size.icon.sm} color={colors.textFaint} />
    </View>
  );
}
