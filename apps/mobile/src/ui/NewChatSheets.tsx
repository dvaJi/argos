// The pickers of a new chat that need more than a plain list of actions: its project and the
// checkout it works in.
import { useState } from "react";
import { View } from "nitro-ui-renderer";
import { baseName, projectKey } from "../lib/projects";
import type { Project } from "../lib/projects";
import { baseRef, CURRENT_CHECKOUT, defaultWorktree, worktreeFrom } from "../lib/worktrees";
import type { GitInfo, Workspace } from "../lib/worktrees";
import { ActionSheet } from "./ActionSheet";
import { Field } from "./Field";
import { space } from "./theme";

export function ProjectSheet({
  projects,
  projectDir,
  required,
  onPick,
  onAdd,
  onClose,
}: {
  projects: Array<Project>;
  projectDir: string | null;
  /** ACP agents can't run without one. */
  required: boolean;
  onPick: (path: string | null) => void;
  onAdd: () => void;
  onClose: () => void;
}) {
  const key = projectDir ? projectKey(projectDir) : null;
  const active = projects.filter((project) => !project.archived || project.key === key);
  // Opened from a folder the server doesn't list as a project.
  const unlisted = projectDir && !active.some((project) => project.key === key) ? projectDir : null;
  return (
    <ActionSheet
      title="Project"
      actions={[
        ...(required ? [] : [{ label: "No project", selected: projectDir === null, onPress: () => onPick(null) }]),
        ...(unlisted
          ? [{ key: unlisted, label: baseName(unlisted), detail: unlisted, selected: true, onPress: onClose }]
          : []),
        ...active.map((project) => ({
          key: project.key,
          label: project.name,
          detail: project.path,
          selected: project.key === key,
          onPress: () => onPick(project.path),
        })),
        { label: "Add project…", onPress: onAdd },
      ]}
      onClose={onClose}
    />
  );
}

/** Branches listed at once; searching narrows the rest. */
const MAX_BRANCHES = 40;

export function WorkspaceSheet({
  git,
  workspace,
  onPick,
  onClose,
}: {
  git: GitInfo;
  workspace: Workspace;
  onPick: (workspace: Workspace) => void;
  onClose: () => void;
}) {
  const [choosingBranch, setChoosingBranch] = useState(false);
  const [query, setQuery] = useState("");
  const [branchName, setBranchName] = useState(workspace.kind === "new" ? workspace.branchName : "");
  const fallback = defaultWorktree(git);
  const start = workspace.kind === "new" ? workspace : fallback?.kind === "new" ? fallback : null;
  const startRef = start ? baseRef(start) : null;

  if (choosingBranch) {
    const needle = query.trim().toLowerCase();
    const branches = git.branches
      .filter((branch) => branch.name.toLowerCase().includes(needle))
      // The current base first, then remote branches, like the desktop.
      .sort(
        (a, b) =>
          Number(b.name === startRef) - Number(a.name === startRef) ||
          Number(b.kind === "remote") - Number(a.kind === "remote"),
      )
      .slice(0, MAX_BRANCHES);
    return (
      <ActionSheet
        title="New worktree from"
        actions={branches.map((branch) => ({
          key: `${branch.kind}:${branch.name}`,
          label: branch.name,
          detail: [branch.isDefault ? "default" : null, branch.isHead ? "current" : null].filter(Boolean).join(" · "),
          selected: branch.name === startRef,
          onPress: () => onPick(worktreeFrom(branch.name, branchName.trim())),
        }))}
        onClose={onClose}
      >
        <View layout={{ gap: space.md }}>
          <Field
            label="New branch name (optional)"
            placeholder="argos/…"
            defaultValue={branchName}
            onChange={setBranchName}
          />
          <Field label="Start from" placeholder="Search branches" onChange={setQuery} />
        </View>
      </ActionSheet>
    );
  }
  return (
    <ActionSheet
      title="Workspace"
      message="A worktree is a separate checkout: the agent's changes never touch your current one."
      actions={[
        {
          label: "Current checkout",
          detail: "Work where the project is now.",
          selected: workspace.kind === "current",
          onPress: () => onPick(CURRENT_CHECKOUT),
        },
        {
          label: "New worktree…",
          detail: startRef ? `Branch off ${startRef}, or pick another branch.` : "Pick a branch to start from.",
          selected: workspace.kind === "new",
          onPress: () => setChoosingBranch(true),
        },
        ...git.worktrees.map((worktree) => ({
          key: worktree.path,
          label: worktree.branch ?? "Detached worktree",
          detail: worktree.path,
          selected: workspace.kind === "existing" && workspace.path === worktree.path,
          onPress: () => onPick({ kind: "existing", path: worktree.path, branch: worktree.branch }),
        })),
      ]}
      onClose={onClose}
    />
  );
}
