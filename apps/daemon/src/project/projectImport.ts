/**
 * "Add project" backend: GitHub repository listing (via `gh`), cloning, and
 * creating empty projects on the daemon host. Everything here runs where the
 * daemon runs (which may be a remote machine), never on the client.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { isValidProjectFolderName, parseRepositoryInput } from "@argos/shared/repositoryInput";
import type { ParsedRepositoryInput } from "@argos/shared/repositoryInput";
import type { GithubRepository, SourceControlStatus } from "@argos/shared-contracts/routes";

export interface CommandResult {
  /** Exit code; null when the process failed to start or was killed. */
  code: number | null;
  stdout: string;
  stderr: string;
  /** The binary was not found. */
  notFound: boolean;
  timedOut: boolean;
}

export type CommandRunner = (
  command: string,
  args: Array<string>,
  options?: { cwd?: string; timeoutMs?: number },
) => Promise<CommandResult>;

const CLONE_TIMEOUT_MS = 10 * 60_000;
const QUERY_TIMEOUT_MS = 20_000;
const MAX_OUTPUT = 16 * 1024 * 1024;
/** After a timeout kill, settle anyway if the pipes never close (orphaned helpers holding them). */
const KILL_GRACE_MS = 5000;

/**
 * Environment for git/gh: never block on a prompt the user can't see
 * (credentials, ssh host keys, passphrases) — fail fast with an error instead.
 */
const NON_INTERACTIVE_ENV: Record<string, string> = {
  GIT_TERMINAL_PROMPT: "0",
  GCM_INTERACTIVE: "never",
  GH_PROMPT_DISABLED: "1",
  GH_NO_UPDATE_NOTIFIER: "1",
  NO_COLOR: "1",
};

/**
 * ssh must not prompt (host key, passphrase) either. Only force BatchMode when
 * the user has no ssh command of their own: `GIT_SSH_COMMAND` would override
 * `core.sshCommand` (often the Windows OpenSSH that talks to the ssh-agent).
 */
let sshEnvPromise: Promise<Record<string, string>> | null = null;
const resolveSshEnv = () =>
  (sshEnvPromise ??= process.env.GIT_SSH_COMMAND
    ? Promise.resolve({})
    : spawnCommand("git", ["config", "--global", "--get", "core.sshCommand"], {}, {}).then((result) =>
        result.code === 0 && result.stdout.trim() ? {} : { GIT_SSH_COMMAND: "ssh -o BatchMode=yes" },
      ));

export const defaultCommandRunner: CommandRunner = async (command, args, options = {}) =>
  spawnCommand(command, args, options, await resolveSshEnv());

function spawnCommand(
  command: string,
  args: Array<string>,
  options: { cwd?: string; timeoutMs?: number },
  extraEnv: Record<string, string>,
): Promise<CommandResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const finish = (result: Omit<CommandResult, "stdout" | "stderr" | "timedOut">) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      resolve({ ...result, stdout, stderr, timedOut });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: {
          ...process.env,
          ...NON_INTERACTIVE_ENV,
          ...extraEnv,
        },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        // Own process group on Unix so a timeout can kill git's helpers too.
        detached: process.platform !== "win32",
      });
    } catch (error) {
      stderr = error instanceof Error ? error.message : String(error);
      resolve({ code: null, stdout, stderr, notFound: isNotFound(error), timedOut });
      return;
    }
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
      graceTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish({ code: null, notFound: false });
      }, KILL_GRACE_MS);
    }, options.timeoutMs ?? QUERY_TIMEOUT_MS);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT) {
        stdout += chunk.toString("utf8");
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT) {
        stderr += chunk.toString("utf8");
      }
    });
    child.on("error", (error) => {
      if (!stderr) {
        stderr = error.message;
      }
      finish({ code: null, notFound: isNotFound(error) });
    });
    child.on("close", (code) => finish({ code, notFound: false }));
  });
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}

function killTree(pid: number | undefined): void {
  if (!pid) {
    return;
  }
  try {
    if (process.platform === "win32") {
      // git clone spawns helpers (git-remote-https); kill the whole tree.
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } else {
      // Negative pid: the whole process group (spawned with `detached`).
      process.kill(-pid, "SIGKILL");
    }
  } catch {
    /* already gone */
  }
}

/** Last meaningful line(s) of a failed command, for user-facing errors. */
function commandError(result: CommandResult, fallback: string): Error {
  if (result.timedOut) {
    return new Error(`${fallback}: timed out`);
  }
  const detail = (result.stderr || result.stdout)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^(Cloning into|remote: (Enumerating|Counting|Compressing))/.test(line))
    .slice(-3)
    .join(" ");
  return new Error(detail ? `${fallback}: ${detail}` : fallback);
}

// ---- status ----

const COMMON_PROJECT_DIRS = [
  "Projects",
  "projects",
  "code",
  "Code",
  "dev",
  "src",
  "repos",
  "Documents/GitHub",
  "source/repos",
];

/**
 * Where new projects should go: the parent of the most recently used project,
 * else a conventional code folder in home, else home itself.
 */
export function suggestProjectsRoot(recentProjectPaths: ReadonlyArray<string>, home: string = homedir()): string {
  for (const projectPath of recentProjectPaths) {
    if (!path.isAbsolute(projectPath)) {
      continue;
    }
    const segments = projectPath.split(/[/\\]/);
    // Agent worktrees / daemon scratch dirs are not where the user keeps projects.
    if (segments.some((segment) => segment === "worktrees" || segment.startsWith(".argos"))) {
      continue;
    }
    const parent = path.dirname(projectPath);
    if (parent === projectPath || !isDirectory(parent)) {
      continue;
    }
    return parent;
  }
  for (const candidate of COMMON_PROJECT_DIRS) {
    const dir = path.join(home, candidate);
    if (isDirectory(dir)) {
      return dir;
    }
  }
  return home;
}

export async function getSourceControlStatus(
  runner: CommandRunner,
  recentProjectPaths: ReadonlyArray<string>,
): Promise<SourceControlStatus> {
  const { git, gh } = await Promise.allKeyed({
    git: runner("git", ["--version"]),
    gh: runner("gh", ["api", "user", "--jq", ".login"], { timeoutMs: 10_000 }),
  });
  const ghInstalled = !gh.notFound;
  const login = gh.code === 0 ? gh.stdout.trim() || null : null;
  const home = homedir();
  return {
    git: git.code === 0,
    gh: { installed: ghInstalled, authenticated: gh.code === 0, login },
    home,
    projectsRoot: suggestProjectsRoot(recentProjectPaths, home),
  };
}

// ---- GitHub repositories ----

interface GhRepoListItem {
  nameWithOwner?: string;
  fullName?: string;
  description?: string | null;
  url?: string;
  isPrivate?: boolean;
  visibility?: string;
  isFork?: boolean;
  updatedAt?: string | null;
}

export function mapGhRepositories(json: string): Array<GithubRepository> {
  const parsed = JSON.parse(json) as unknown;
  if (!Array.isArray(parsed)) {
    return [];
  }
  const repositories: Array<GithubRepository> = [];
  for (const item of parsed as Array<GhRepoListItem>) {
    const nameWithOwner = item.nameWithOwner ?? item.fullName;
    if (!nameWithOwner) {
      continue;
    }
    repositories.push({
      nameWithOwner,
      description: item.description || null,
      url: item.url ?? `https://github.com/${nameWithOwner}`,
      isPrivate: item.isPrivate ?? (item.visibility !== undefined && item.visibility !== "public"),
      isFork: item.isFork ?? false,
      updatedAt: item.updatedAt ?? null,
    });
  }
  return repositories;
}

export async function listGithubRepositories(
  runner: CommandRunner,
  input: { query?: string; limit?: number },
): Promise<Array<GithubRepository>> {
  const query = input.query?.trim() ?? "";
  // `gh search repos` and `gh repo list` expose different JSON fields.
  const args = query
    ? [
        "search",
        "repos",
        "--limit",
        String(input.limit ?? 30),
        "--json",
        "fullName,description,url,visibility,isFork,updatedAt",
        "--",
        query,
      ]
    : [
        "repo",
        "list",
        "--limit",
        // Everything the user owns, so filtering finds older repositories too.
        String(input.limit ?? 1000),
        "--json",
        "nameWithOwner,description,url,isPrivate,isFork,updatedAt",
      ];
  const result = await runner("gh", args);
  if (result.notFound) {
    throw new Error("GitHub CLI (gh) is not installed on the daemon host");
  }
  if (result.code !== 0) {
    throw commandError(result, "Could not list GitHub repositories");
  }
  return mapGhRepositories(result.stdout || "[]");
}

// ---- clone / create ----

function isDirectory(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/** Expand `~` and require an absolute path. */
export function resolveParentDir(parentDir: string, home: string = homedir()): string {
  const trimmed = parentDir.trim();
  const expanded = trimmed === "~" ? home : trimmed.replace(/^~(?=[/\\])/, home);
  if (!path.isAbsolute(expanded)) {
    throw new Error(`Location must be an absolute path: ${parentDir}`);
  }
  return path.normalize(expanded);
}

function resolveTarget(parentDir: string, folderName: string): string {
  const name = folderName.trim();
  if (!isValidProjectFolderName(name)) {
    throw new Error(`Invalid folder name: ${folderName}`);
  }
  return path.join(resolveParentDir(parentDir), name);
}

/** Does `origin` of the repo at `target` point at the same repository as `parsed`? */
export function sameRepository(originUrl: string, parsed: ParsedRepositoryInput): boolean {
  const origin = parseRepositoryInput(originUrl);
  if (!origin) {
    return false;
  }
  if (origin.kind === "github" && parsed.kind === "github") {
    return origin.nameWithOwner.toLowerCase() === parsed.nameWithOwner.toLowerCase();
  }
  // Scheme and host are case-insensitive; the repository path may not be.
  const normalize = (url: string) =>
    url
      .replace(/\.git$/i, "")
      .replace(/\/+$/, "")
      .replace(/^([a-z+]+:\/\/[^/]+|[^@\s/]+@[^:/\s]+:)/i, (prefix) => prefix.toLowerCase());
  return normalize(origin.cloneUrl) === normalize(parsed.cloneUrl);
}

export async function cloneRepository(
  runner: CommandRunner,
  input: { repository: string; parentDir: string; folderName: string; useGh: boolean },
): Promise<{ path: string; alreadyExisted: boolean }> {
  const parsed = parseRepositoryInput(input.repository);
  if (!parsed) {
    throw new Error(`Not a repository URL or owner/name: ${input.repository}`);
  }
  const target = resolveTarget(input.parentDir, input.folderName);
  const lockKey = process.platform === "win32" || process.platform === "darwin" ? target.toLowerCase() : target;
  if (cloningTargets.has(lockKey)) {
    throw new Error(`A clone into ${target} is already in progress`);
  }
  cloningTargets.add(lockKey);
  try {
    return await cloneInto(runner, parsed, target, input.useGh);
  } finally {
    cloningTargets.delete(lockKey);
  }
}

/** Targets with a clone in flight in this daemon (two requests must not share a folder). */
const cloningTargets = new Set<string>();

async function cloneInto(
  runner: CommandRunner,
  parsed: ParsedRepositoryInput,
  target: string,
  useGh: boolean,
): Promise<{ path: string; alreadyExisted: boolean }> {
  mkdirSync(path.dirname(target), { recursive: true });
  // Reserve the folder atomically: only a folder this request created is
  // removed when the clone fails.
  let createdTarget = false;
  try {
    mkdirSync(target);
    createdTarget = true;
  } catch (error) {
    if ((error as { code?: unknown }).code !== "EEXIST") {
      throw error;
    }
  }
  if (!createdTarget) {
    if (!isDirectory(target)) {
      throw new Error(`A file already exists at ${target}`);
    }
    if (readdirSync(target).length > 0) {
      const origin = await runner("git", ["-C", target, "remote", "get-url", "origin"]);
      if (origin.code === 0 && sameRepository(origin.stdout.trim(), parsed)) {
        return { path: target, alreadyExisted: true };
      }
      throw new Error(`Folder already exists and is not empty: ${target}`);
    }
  }

  // `gh repo clone` uses gh's stored credentials, so private repositories work
  // without `gh auth setup-git`. Plain git for everything else.
  const result =
    parsed.kind === "github" && useGh
      ? await runner("gh", ["repo", "clone", parsed.nameWithOwner, target, "--", "-c", "protocol.ext.allow=never"], {
          timeoutMs: CLONE_TIMEOUT_MS,
        })
      : await runner("git", ["-c", "protocol.ext.allow=never", "clone", "--", parsed.cloneUrl, target], {
          timeoutMs: CLONE_TIMEOUT_MS,
        });

  if (result.code !== 0) {
    if (createdTarget) {
      try {
        rmSync(target, { recursive: true, force: true });
      } catch {
        /* best-effort cleanup of a partial clone */
      }
    }
    if (result.notFound) {
      throw new Error(`${parsed.kind === "github" && useGh ? "gh" : "git"} is not installed on the daemon host`);
    }
    throw commandError(result, "Clone failed");
  }
  return { path: target, alreadyExisted: false };
}

export async function createProject(
  runner: CommandRunner,
  input: { parentDir: string; folderName: string; initGit: boolean },
): Promise<{ path: string }> {
  const target = resolveTarget(input.parentDir, input.folderName);
  if (existsSync(target) && (!isDirectory(target) || readdirSync(target).length > 0)) {
    throw new Error(`Folder already exists: ${target}`);
  }
  mkdirSync(target, { recursive: true });
  if (input.initGit) {
    const result = await runner("git", ["init"], { cwd: target });
    if (result.code !== 0) {
      throw commandError(result, "git init failed");
    }
  }
  return { path: target };
}

export function assertExistingDirectory(target: string): string {
  const resolved = resolveParentDir(target);
  if (!isDirectory(resolved)) {
    throw new Error(`Folder does not exist: ${target}`);
  }
  return resolved;
}
