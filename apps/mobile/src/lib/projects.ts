import { ArgosError } from "./errors";
import type { ModelRef } from "./agents";
import type { ArgosClient } from "./argos";

// Projects on the paired server: folders chats run in. The list joins three daemon routes,
// the same sources the desktop sidebar uses:
//   - project.listRecent: session project dirs plus folders added by clone / create / add
//   - project.listSettings: name, pin and archive overrides (docs/features/project-settings)
//   - project.listEnvironments: chat counts per folder

/**
 * Port of `normalizeProjectKey` (packages/shared/src/projectKey.ts; this app is outside the
 * workspace). Paths compare equal regardless of separators, trailing slashes and, for Windows
 * drive or UNC paths, letter case.
 */
export function projectKey(path: string): string {
  let key = path.trim().replaceAll("\\", "/");
  key = key.replaceAll(/(?!^)\/{2,}/g, "/");
  if (key.length > 1 && key.endsWith("/") && !/^[a-zA-Z]:\/$/.test(key)) {
    key = key.slice(0, -1);
  }
  const isWindowsPath = /^[a-zA-Z]:(\/|$)/.test(key) || key.startsWith("//");
  return isWindowsPath ? key.toLowerCase() : key;
}

/** True when `child` is `parent` or inside it (a chat in a project subfolder belongs to it). */
export function isWithinProject(child: string, parent: string): boolean {
  const childKey = projectKey(child);
  const parentKey = projectKey(parent);
  return childKey === parentKey || childKey.startsWith(parentKey.endsWith("/") ? parentKey : `${parentKey}/`);
}

export function baseName(path: string): string {
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) || path
  );
}

export type Project = {
  path: string;
  key: string;
  /** Custom name, else the folder name. */
  name: string;
  customName: string | null;
  pinned: boolean;
  archived: boolean;
  chatCount: number;
  lastUsedAt: number;
  /** The model new chats in this project start with, when set on the desktop. */
  defaultModel: ModelRef | null;
  /** New chats in this project start in their own git worktree. */
  startsInWorktree: boolean;
  /** Folders of its git worktrees with chats: those chats belong to this project. */
  worktrees: Array<string>;
};

/** Name of the project a chat runs in: its custom name when set, else the folder name. */
export function projectLabel(projectDir: string | null, projects: Array<Project>): string {
  if (!projectDir) {
    return "";
  }
  const key = projectKey(projectDir);
  const project =
    projects.find((candidate) => candidate.key === key) ??
    projects.find((candidate) => candidate.worktrees.some((path) => projectKey(path) === key));
  return project?.name ?? baseName(projectDir);
}

export type RecentProject = { path: string; lastAccessedAt: number };
export type ProjectSettings = {
  key: string;
  path: string;
  name: string | null;
  pinnedAt: number | null;
  archivedAt: number | null;
  updatedAt: number;
  defaultModel?: ModelRef | null;
  defaultWorkspace?: "current" | "worktree" | null;
};
export type Environment = { path: string; sessionCount: number; lastUsedAt: number; isTemp: boolean };
export type Checkout = { path: string; repoRoot: string | null; isLinkedWorktree: boolean };

/**
 * Joins the three sources into one list: pinned first (oldest pin first, so the order is
 * stable), then by last use. Archived projects come last. `recent` is the source of truth for
 * live projects (the daemon drops added folders that no longer exist); settings alone only
 * contribute archived projects, which `recent` leaves out. Daemon temp folders are not projects,
 * and a git worktree counts as its repository.
 */
export function buildProjects(
  recent: Array<RecentProject>,
  settings: Array<ProjectSettings>,
  environments: Array<Environment>,
  checkouts: Array<Checkout> = [],
): Array<Project> {
  const settingsByKey = new Map(settings.map((entry) => [projectKey(entry.path), entry]));
  const envByKey = new Map(environments.map((env) => [projectKey(env.path), env]));
  const repoByKey = new Map(
    checkouts.flatMap((checkout) =>
      checkout.isLinkedWorktree && checkout.repoRoot ? [[projectKey(checkout.path), checkout.repoRoot] as const] : [],
    ),
  );
  const byKey = new Map<string, Project>();

  const add = (path: string, lastUsedAt: number) => {
    const key = projectKey(path);
    const env = envByKey.get(key);
    if (env?.isTemp) {
      return;
    }
    const existing = byKey.get(key);
    if (existing) {
      existing.lastUsedAt = Math.max(existing.lastUsedAt, lastUsedAt);
      return;
    }
    const setting = settingsByKey.get(key);
    const customName = setting?.name?.trim() || null;
    byKey.set(key, {
      path,
      key,
      name: customName ?? baseName(path),
      customName,
      pinned: setting?.pinnedAt != null,
      archived: setting?.archivedAt != null,
      chatCount: env?.sessionCount ?? 0,
      lastUsedAt: Math.max(lastUsedAt, env?.lastUsedAt ?? 0),
      defaultModel: setting?.defaultModel ?? null,
      startsInWorktree: setting?.defaultWorkspace === "worktree",
      worktrees: [],
    });
  };

  for (const entry of recent) {
    const repo = repoByKey.get(projectKey(entry.path));
    add(repo ?? entry.path, entry.lastAccessedAt);
    const project = repo ? byKey.get(projectKey(repo)) : undefined;
    if (project) {
      project.worktrees.push(entry.path);
      project.chatCount += envByKey.get(projectKey(entry.path))?.sessionCount ?? 0;
    }
  }
  for (const entry of settings) {
    if (entry.archivedAt != null) {
      add(entry.path, entry.updatedAt);
    }
  }

  const pinOrder = (project: Project) => settingsByKey.get(project.key)?.pinnedAt ?? 0;
  return [...byKey.values()].sort(
    (a, b) =>
      Number(a.archived) - Number(b.archived) ||
      Number(b.pinned) - Number(a.pinned) ||
      (a.pinned && b.pinned ? pinOrder(a) - pinOrder(b) : 0) ||
      b.lastUsedAt - a.lastUsedAt,
  );
}

const checkoutCache = new WeakMap<object, Map<string, Checkout>>();

/**
 * Which folders are git worktrees, and of what repository. The server runs git for each folder
 * and projects reload often, so answers are kept: a folder doesn't change repository. It only
 * looks into folders with chats (`withChats`); the others are asked about again later.
 */
export async function fetchCheckouts(
  client: Pick<ArgosClient, "route">,
  paths: Array<string>,
  withChats: Set<string>,
): Promise<Array<Checkout>> {
  const known = checkoutCache.get(client) ?? new Map<string, Checkout>();
  checkoutCache.set(client, known);
  const unknown = paths.filter((path) => withChats.has(projectKey(path)) && !known.has(projectKey(path)));
  if (unknown.length > 0) {
    try {
      const { checkouts } = await client.route<{ checkouts: Array<Checkout> }>("project.describeCheckouts", {
        paths: unknown,
      });
      for (const checkout of checkouts) {
        known.set(projectKey(checkout.path), checkout);
      }
    } catch (error) {
      // Without an answer, each worktree shows as its own project.
      console.warn("[projects] describeCheckouts failed", error);
    }
  }
  return paths.flatMap((path) => known.get(projectKey(path)) ?? []);
}

export async function fetchProjects(client: ArgosClient): Promise<Array<Project>> {
  const [recent, settings, environments] = await Promise.all([
    client.route<{ projects: Array<RecentProject> }>("project.listRecent", { limit: 100 }),
    client.route<{ projects: Array<ProjectSettings> }>("project.listSettings", {}),
    client.route<{ environments: Array<Environment> }>("project.listEnvironments", {}),
  ]);
  const checkouts = await fetchCheckouts(
    client,
    recent.projects.map((project) => project.path),
    new Set(environments.environments.map((env) => projectKey(env.path))),
  );
  return buildProjects(recent.projects, settings.projects, environments.environments, checkouts);
}

export type ProjectPatch = { name?: string | null; pinned?: boolean; archived?: boolean };

export async function updateProject(client: ArgosClient, path: string, patch: ProjectPatch): Promise<void> {
  await client.route("project.updateSettings", { path, patch });
}

export type SourceControlStatus = {
  git: boolean;
  gh: { installed: boolean; authenticated: boolean; login: string | null };
  home: string;
  projectsRoot: string;
};

export type GithubRepository = { nameWithOwner: string; description: string | null; isPrivate: boolean };

export function sourceControlStatus(client: ArgosClient): Promise<SourceControlStatus> {
  return client.route<SourceControlStatus>("project.sourceControlStatus", {});
}

export async function listGithubRepositories(client: ArgosClient, query: string): Promise<Array<GithubRepository>> {
  const trimmed = query.trim();
  const result = await client.route<{ repositories: Array<GithubRepository> }>("project.listGithubRepositories", {
    ...(trimmed && { query: trimmed }),
    limit: 30,
  });
  return result.repositories;
}

/** Folder name for a clone: the repository name from `owner/repo`, a URL or an ssh address. */
export function repositoryFolderName(repository: string): string {
  const cleaned = repository
    .trim()
    .replace(/\.git$/, "")
    .replace(/[\\/]+$/, "");
  return cleaned.split(/[/:]/).at(-1) ?? "";
}

/** Joins a parent folder and a child name with the parent's separator style. */
export function joinPath(parent: string, child: string): string {
  const separator = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
  return `${parent.replace(/[\\/]+$/, "")}${separator}${child}`;
}

const CLONE_POLL_MS = 3000;
const CLONE_WAIT_MS = 10 * 60_000;

/**
 * Clones a repository into `parentDir/folderName`. The daemon's HTTP server drops requests
 * that run longer than its idle timeout (Bun's default, 10 s) while the clone carries on and
 * registers the project when done. So a dropped or timed-out request is not a failure: watch
 * the project list for the new folder instead. `onWaiting` fires when that starts.
 */
export async function cloneRepository(
  client: ArgosClient,
  repository: string,
  parentDir: string,
  folderName: string,
  { onWaiting, isCancelled }: { onWaiting: () => void; isCancelled: () => boolean },
): Promise<string> {
  try {
    const result = await client.route<{ path: string }>("project.cloneRepository", {
      repository: repository.trim(),
      parentDir: parentDir.trim(),
      folderName: folderName.trim(),
    });
    return result.path;
  } catch (error) {
    if (!(error instanceof ArgosError) || (error.code !== "request_timeout" && error.code !== "endpoint_unreachable")) {
      throw error;
    }
  }
  onWaiting();
  const key = projectKey(joinPath(parentDir.trim(), folderName.trim()));
  const deadline = Date.now() + CLONE_WAIT_MS;
  while (Date.now() < deadline && !isCancelled()) {
    await new Promise<void>((resolve) => setTimeout(resolve, CLONE_POLL_MS));
    try {
      const found = (await fetchProjects(client)).find((project) => project.key === key);
      if (found) {
        return found.path;
      }
    } catch {
      // Keep waiting through brief disconnects.
    }
  }
  throw new ArgosError(
    "clone_unconfirmed",
    "The clone hasn't shown up yet. It may have failed, or still be running: check Projects in a minute.",
  );
}

export async function createProject(
  client: ArgosClient,
  parentDir: string,
  folderName: string,
  initGit: boolean,
): Promise<string> {
  const result = await client.route<{ path: string }>("project.create", {
    parentDir: parentDir.trim(),
    folderName: folderName.trim(),
    initGit,
  });
  return result.path;
}

export type Folder = { name: string; path: string };

/** One folder on the server and the folders inside it (hidden ones left out). */
export type FolderListing = { path: string; parent: string | null; home: string; folders: Array<Folder> };

/**
 * Lists a folder on the server, the route behind the desktop folder picker. No path, `~` or a
 * path that isn't a readable folder gives the server user's home folder.
 */
export async function browseFolder(client: ArgosClient, path?: string): Promise<FolderListing> {
  const trimmed = path?.trim();
  const result = await client.route<{
    path: string;
    parent: string | null;
    home: string;
    entries: Array<{ name: string; path: string; isDirectory: boolean }>;
  }>("workspace.browseDirectory", trimmed ? { path: trimmed } : {});
  return {
    path: result.path,
    parent: result.parent,
    home: result.home,
    folders: result.entries
      .filter((entry) => entry.isDirectory)
      .map(({ name, path: entryPath }) => ({ name, path: entryPath })),
  };
}

export async function addExistingProject(client: ArgosClient, path: string): Promise<string> {
  const result = await client.route<{ path: string }>("project.addExisting", { path: path.trim() });
  return result.path;
}
