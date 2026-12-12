// Where a new chat works: the project's current checkout, a new git worktree made from a
// branch, or a worktree Argos made earlier. The desktop's WorktreeSelector (packages/ui) is
// the model for the choices and defaults.
import type { ArgosClient } from "./argos";
import { ArgosError } from "./errors";

export type GitBranch = { name: string; kind: "local" | "remote"; isDefault: boolean; isHead: boolean };
export type GitWorktree = { path: string; branch: string | null; isManaged: boolean };
export type GitInfo = { branches: Array<GitBranch>; worktrees: Array<GitWorktree> };

export type Workspace =
  | { kind: "current" }
  /** `baseBranch` without "origin/"; `branchName` empty for an automatic name. */
  | { kind: "new"; baseBranch: string; fromRemote: boolean; branchName: string }
  | { kind: "existing"; path: string; branch: string | null };

export const CURRENT_CHECKOUT: Workspace = { kind: "current" };

type RouteClient = Pick<ArgosClient, "route">;

/** The repository's branches and worktrees; null when the folder isn't a git repository. */
export async function fetchGitInfo(client: RouteClient, projectDir: string): Promise<GitInfo | null> {
  // The daemon only answers for folders it knows as workspaces.
  await client.route("workspace.register", { workspacePath: projectDir, mode: "workspace" });
  const [{ isRepo, branches }, { worktrees }] = await Promise.all([
    client.route<{ isRepo: boolean; branches: Array<GitBranch> }>("workspace.gitListBranches", {
      workspacePath: projectDir,
    }),
    client.route<{ worktrees: Array<GitWorktree> }>("workspace.gitListWorktrees", { workspacePath: projectDir }),
  ]);
  return isRepo && branches.length > 0 ? { branches, worktrees: worktrees.filter((entry) => entry.isManaged) } : null;
}

const ORIGIN = "origin/";

/** A new worktree from this branch ("origin/…" names the remote one). */
export function worktreeFrom(branch: string, branchName = ""): Workspace {
  return branch.startsWith(ORIGIN)
    ? { kind: "new", baseBranch: branch.slice(ORIGIN.length), fromRemote: true, branchName }
    : { kind: "new", baseBranch: branch, fromRemote: false, branchName };
}

/** A new worktree from the default branch: origin's default, any origin branch, the local default. */
export function defaultWorktree({ branches }: GitInfo): Workspace | null {
  const onOrigin = branches.filter((branch) => branch.kind === "remote" && branch.name.startsWith(ORIGIN));
  const base =
    onOrigin.find((branch) => branch.isDefault) ??
    onOrigin[0] ??
    branches.find((branch) => branch.kind === "local" && branch.isDefault);
  return base ? worktreeFrom(base.name) : null;
}

/** The full name of the branch a new worktree starts from. */
export function baseRef(workspace: Extract<Workspace, { kind: "new" }>): string {
  return workspace.fromRemote ? `${ORIGIN}${workspace.baseBranch}` : workspace.baseBranch;
}

export function workspaceLabel(workspace: Workspace): string {
  switch (workspace.kind) {
    case "current":
      return "Current checkout";
    case "new":
      return `New worktree · ${baseRef(workspace)}`;
    case "existing":
      return `Worktree · ${workspace.branch ?? "detached"}`;
  }
}

/** The daemon's own naming (`argos/<8 hex>`), made here so a lost answer can be traced by branch. */
function automaticBranchName(): string {
  return `argos/${Math.floor(Math.random() * 2 ** 32)
    .toString(16)
    .padStart(8, "0")}`;
}

const POLL_MS = 2000;
const WAIT_MS = 3 * 60_000;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Creates the worktree. The daemon fetches from origin first, and its HTTP server drops a
 * request after 10 s while git carries on, so a dropped request isn't a failure: look for the
 * branch among the worktrees, and use it once the daemon answers for that folder, which is
 * after the checkout finished.
 */
export async function createWorktree(
  client: RouteClient,
  projectDir: string,
  workspace: Extract<Workspace, { kind: "new" }>,
  sleep: (ms: number) => Promise<void> = wait,
): Promise<Extract<Workspace, { kind: "existing" }>> {
  const branch = workspace.branchName.trim() || automaticBranchName();
  await client.route("workspace.register", { workspacePath: projectDir, mode: "workspace" });
  try {
    const { worktree } = await client.route<{ worktree: { worktreePath: string; branch: string } }>(
      "workspace.gitCreateWorktree",
      {
        workspacePath: projectDir,
        baseBranch: workspace.baseBranch,
        fromRemote: workspace.fromRemote,
        branchName: branch,
      },
    );
    return { kind: "existing", path: worktree.worktreePath, branch: worktree.branch };
  } catch (error) {
    if (!(error instanceof ArgosError) || (error.code !== "request_timeout" && error.code !== "endpoint_unreachable")) {
      throw error;
    }
  }
  for (let waited = 0; waited < WAIT_MS; waited += POLL_MS) {
    await sleep(POLL_MS);
    try {
      const { worktrees } = await client.route<{ worktrees: Array<GitWorktree> }>("workspace.gitListWorktrees", {
        workspacePath: projectDir,
      });
      const path = worktrees.find((entry) => entry.branch === branch)?.path;
      if (path) {
        const { isRepo } = await client.route<{ isRepo: boolean }>("workspace.gitListBranches", {
          workspacePath: path,
        });
        if (isRepo) {
          return { kind: "existing", path, branch };
        }
      }
    } catch {
      // Keep waiting through brief disconnects.
    }
  }
  throw new ArgosError(
    "worktree_unconfirmed",
    "The worktree hasn't shown up. Check the project's worktrees and retry.",
  );
}
