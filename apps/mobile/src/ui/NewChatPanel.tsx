import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import type { AgentSummary } from "../lib/agents";
import { workspaceLabel } from "../lib/worktrees";
import type { Workspace } from "../lib/worktrees";
import { ComposerChip } from "./Composer";
import { Icon } from "./Icon";
import type { IconName } from "./Icon";
import { Mark } from "./ListParts";
import { Pressable } from "./Pressable";
import { colors, radius, size, space, typography } from "./theme";

/** Starters for an empty chat: a tap puts the text in the composer, ready to finish or send. */
const SUGGESTIONS: Array<{ icon: IconName; label: string; prompt: string; needsProject?: boolean }> = [
  { icon: "eye", label: "Explain this project", prompt: "Explain how this project is organized.", needsProject: true },
  { icon: "gitBranch", label: "Review my changes", prompt: "Review my uncommitted changes.", needsProject: true },
  { icon: "wrench", label: "Fix a bug", prompt: "Help me fix a bug: ", needsProject: true },
  { icon: "pencil", label: "Draft a message", prompt: "Help me write a message about " },
  { icon: "globe", label: "Look something up", prompt: "Find out " },
  { icon: "listChecks", label: "Make a plan", prompt: "Help me plan " },
];

/** The empty part of a new chat: who it's with, centered, and where it runs, above the composer. */
export function NewChatPanel({
  agent,
  projectName,
  workspace,
  showWorkspace,
  onPickAgent,
  onPickProject,
  onPickWorkspace,
  onSuggest,
  compact,
}: {
  agent: AgentSummary | null;
  /** Null when no project is picked. */
  projectName: string | null;
  /** Null while the project's default is worked out. */
  workspace: Workspace | null;
  /** False when the project isn't a git repository. */
  showWorkspace: boolean;
  onPickAgent: () => void;
  onPickProject: () => void;
  onPickWorkspace: () => void;
  onSuggest: (prompt: string) => void;
  /** The keyboard is up or a message is being written: only the heading stays. */
  compact: boolean;
}) {
  const needsProject = agent?.type === "acp" && projectName === null;
  const suggestions = SUGGESTIONS.filter((entry) => Boolean(entry.needsProject) === (projectName !== null));
  return (
    <View layout={{ flex: 1 }}>
      <View
        layout={{ flex: 1, justifyContent: "center", alignItems: "center", gap: space.lg, paddingHorizontal: space.xl }}
      >
        {compact ? null : <Mark width={size.mark.empty} />}
        <Text {...typography.largeTitle} color={colors.text} textAlign="center" numberOfLines={3}>
          {projectName ? `What should we do in ${projectName}?` : "What should we work on?"}
        </Text>
        <Pressable
          onPress={onPickAgent}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: space.sm,
            height: size.hitTarget,
            paddingHorizontal: space.lg,
            borderWidth: 1,
          }}
          style={{ cornerRadius: radius.pill, background: colors.surface, borderColor: colors.border }}
        >
          <Icon name="bot" size={size.icon.sm} color={colors.link} />
          <Text {...typography.callout} fontWeight="medium" color={colors.text} numberOfLines={1}>
            {agent?.name ?? "Choose an agent"}
          </Text>
          <Icon name="chevronDown" size={size.icon.xs} color={colors.textFaint} />
        </Pressable>
        {compact ? null : (
          <View layout={{ alignSelf: "stretch", gap: space.sm, marginTop: space.sm }}>
            {suggestions.map((entry) => (
              <Pressable
                key={entry.label}
                onPress={() => onSuggest(entry.prompt)}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: space.md,
                  minHeight: size.control,
                  paddingHorizontal: space.lg,
                }}
                style={{ cornerRadius: radius.md, background: colors.surface }}
              >
                <Icon name={entry.icon} size={size.icon.sm} color={colors.textMuted} />
                <Text {...typography.callout} color={colors.text}>
                  {entry.label}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
      </View>

      {needsProject ? (
        <Pressable
          onPress={onPickProject}
          layout={{ marginHorizontal: space.md, marginBottom: space.sm, padding: space.md }}
          style={{ cornerRadius: radius.md, background: colors.attentionSurface }}
        >
          <Text {...typography.subhead} color={colors.attention}>
            {`${agent.name} needs a project. Pick one to start chatting.`}
          </Text>
        </Pressable>
      ) : null}
      <ScrollView layout={{ flex: 0, flexDirection: "row" }} showsHorizontalScrollIndicator={false}>
        <ScrollViewContent layout={{ flexShrink: 0, flexDirection: "row", gap: space.xs, paddingHorizontal: space.md }}>
          <ComposerChip icon="folder" label={projectName ?? "No project"} onPress={onPickProject} />
          {showWorkspace ? (
            <ComposerChip
              icon="gitBranch"
              label={workspace ? workspaceLabel(workspace) : "New worktree"}
              onPress={onPickWorkspace}
            />
          ) : null}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}
