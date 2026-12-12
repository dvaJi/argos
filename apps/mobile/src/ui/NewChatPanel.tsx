import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import type { AgentSummary } from "../lib/agents";
import { workspaceLabel } from "../lib/worktrees";
import type { Workspace } from "../lib/worktrees";
import { ComposerChip } from "./Composer";
import { Icon } from "./Icon";
import { Pressable } from "./Pressable";
import { colors, radius, size, space, typography } from "./theme";

/** The empty part of a new chat: who it's with, centered, and where it runs, above the composer. */
export function NewChatPanel({
  agent,
  projectName,
  workspace,
  showWorkspace,
  onPickAgent,
  onPickProject,
  onPickWorkspace,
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
}) {
  const needsProject = agent?.type === "acp" && projectName === null;
  return (
    <View layout={{ flex: 1 }}>
      <View
        layout={{ flex: 1, justifyContent: "center", alignItems: "center", gap: space.lg, paddingHorizontal: space.xl }}
      >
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
