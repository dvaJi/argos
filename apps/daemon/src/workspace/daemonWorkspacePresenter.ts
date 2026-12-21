import fs from "node:fs";
import { isProjectPathWithin, normalizeProjectKey } from "@argos/shared/projectKey";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { watch } from "chokidar";
import type { FSWatcher } from "chokidar";
import type { IEventPublisher } from "@argos/backend-core";
import { workspaceInvalidatedEvent } from "@argos/shared-contracts/events";
import type {
  ResolveMarkdownLinkedFileInput,
  WorkspaceFileMetadata,
  WorkspaceFileNode,
  WorkspaceFilePreview,
  WorkspaceFilePreviewKind,
  WorkspaceGitBranch,
  WorkspaceGitChangeType,
  WorkspaceGitDiff,
  WorkspaceGitFileChange,
  WorkspaceGitState,
  WorkspaceGitWorktree,
  WorkspaceGitWorktreeCreation,
  WorkspaceInvalidationEvent,
  WorkspaceInvalidationKind,
  WorkspaceInvalidationSource,
  WorkspaceLinkedFileResolution,
} from "@argos/shared/presenter";

const execFileAsync = promisify(execFile);

const execGit = async (workspacePath: string, args: Array<string>): Promise<string | null> => {
  try {
    const result = await execFileAsync("git", args, {
      cwd: workspacePath,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    });
    return result.stdout.trimEnd();
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: string }).code === "ENOENT"
    ) {
      return null;
    }
    throw error;
  }
};

const WATCH_IGNORED_DIRS = [
  "node_modules",
  "dist",
  "build",
  "__pycache__",
  ".venv",
  "venv",
  ".idea",
  ".vscode",
  ".cache",
  "coverage",
  ".next",
  ".nuxt",
  "out",
  ".turbo",
] as const;

const WATCH_DEBOUNCE_MS = 120;
const WATCH_STABILITY_THRESHOLD_MS = 250;
const WATCH_POLL_INTERVAL_MS = 100;
const READ_TEXT_MAX_BYTES = 2 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8192;
const SEARCH_MAX_RESULTS = 200;
/** Limits on untracked files synthesized into one diff: a few data files can add up to hundreds of MB. */
const UNTRACKED_DIFF_MAX_FILES = 100;
const UNTRACKED_DIFF_MAX_BYTES = 4 * 1024 * 1024;

const MIME_BY_EXTENSION: Record<string, string> = {
  md: "text/markdown",
  markdown: "text/markdown",
  mdx: "text/markdown",
  html: "text/html",
  htm: "text/html",
  pdf: "application/pdf",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  bmp: "image/bmp",
  json: "application/json",
  ts: "application/typescript",
  tsx: "application/typescript",
  js: "application/javascript",
  jsx: "application/javascript",
  css: "text/css",
  xml: "application/xml",
  yaml: "application/yaml",
  yml: "application/yaml",
  py: "text/x-python",
  rb: "text/x-ruby",
  rs: "text/x-rust",
  go: "text/x-go",
  sh: "application/x-sh",
  txt: "text/plain",
};

const getInvalidationPriority = (kind: WorkspaceInvalidationKind): number => {
  switch (kind) {
    case "full":
      return 3;
    case "fs":
      return 2;
    case "git":
      return 1;
    default:
      return 0;
  }
};

type WorkspaceWatchRuntime = {
  workspacePath: string;
  refCount: number;
  contentWatcher: FSWatcher;
  gitWatcher: FSWatcher | null;
  gitWatchKey: string | null;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  pendingKind: WorkspaceInvalidationKind | null;
  pendingSource: WorkspaceInvalidationSource | null;
  disposed: boolean;
};

/**
 * Daemon-side workspace presenter. A Bun port of the desktop `WorkspacePresenter`:
 * file-tree reads, file preview (HTTP preview URLs instead of an Electron custom
 * protocol), git status/diff, file editing, and chokidar watchers that publish
 * `workspace.invalidated` over the daemon event publisher. `revealFileInFolder`
 * and `openFile` are desktop-only (Electron `shell`) and throw here.
 */
export class DaemonWorkspacePresenter {
  private readonly allowedPaths = new Set<string>();
  private readonly allowedExactPaths = new Set<string>();
  private readonly eventPublisher: IEventPublisher;
  private baseUrl: string;
  private readonly worktreesRootDir: string;
  private readonly watchRuntimes = new Map<string, WorkspaceWatchRuntime>();

  constructor(eventPublisher: IEventPublisher, baseUrl: string, worktreesRootDir?: string) {
    this.eventPublisher = eventPublisher;
    this.baseUrl = baseUrl.replace(/\/$/, "");
    // Daemon-managed root for agent worktrees (kept outside user repositories,
    // mirroring t3code's central `<dataDir>/worktrees` layout).
    this.worktreesRootDir = worktreesRootDir ?? path.join(os.homedir(), ".argos-daemon", "worktrees");
  }

  /** Update the HTTP origin used to build preview URLs (after the server bound its port). */
  setBaseUrl(baseUrl: string): void {
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }

  // ---- registration / security boundary ----

  async registerWorkspace(workspacePath: string): Promise<void> {
    this.allowedPaths.add(path.resolve(workspacePath));
  }

  async registerWorkdir(workdir: string): Promise<void> {
    await this.registerWorkspace(workdir);
  }

  async unregisterWorkspace(workspacePath: string): Promise<void> {
    this.allowedPaths.delete(path.resolve(workspacePath));
  }

  async unregisterWorkdir(workdir: string): Promise<void> {
    await this.unregisterWorkspace(workdir);
  }

  /** Public for the HTTP preview endpoint. Authorizes reads/previews only. */
  isPathAllowed(targetPath: string): boolean {
    return (
      this.isPathWithinRegisteredWorkspace(targetPath) ||
      this.allowedExactPaths.has(this.normalizePathForAccess(targetPath))
    );
  }

  /**
   * Stricter check for mutations (write/delete/rename/create): the target must
   * live inside a *registered workspace*. Exact-file authorization (granted to
   * external files resolved from chat links, for read/preview only) intentionally
   * does NOT grant mutation access — otherwise a resolved external file could be
   * overwritten/deleted.
   */
  private isPathWithinRegisteredWorkspace(targetPath: string): boolean {
    const normalizedTarget = this.normalizePathForAccess(targetPath);
    const targetWithSep = normalizedTarget.endsWith(path.sep) ? normalizedTarget : `${normalizedTarget}${path.sep}`;
    for (const workspace of this.allowedPaths) {
      const normalizedWorkspace = this.normalizePathForAccess(workspace);
      const workspaceWithSep = normalizedWorkspace.endsWith(path.sep)
        ? normalizedWorkspace
        : `${normalizedWorkspace}${path.sep}`;
      if (normalizedTarget === normalizedWorkspace || targetWithSep.startsWith(workspaceWithSep)) {
        return true;
      }
    }
    return false;
  }

  private authorizeExactFile(filePath: string): string {
    const normalized = this.normalizePathForAccess(filePath);
    this.allowedExactPaths.add(normalized);
    return normalized;
  }

  private normalizePathForAccess(targetPath: string): string {
    try {
      return path.normalize(fs.realpathSync(targetPath));
    } catch {
      return path.normalize(path.resolve(targetPath));
    }
  }

  private getWorkspaceRootForPath(targetPath: string): string | null {
    const normalizedTarget = this.normalizePathForAccess(targetPath);
    for (const workspace of this.allowedPaths) {
      const normalizedWorkspace = this.normalizePathForAccess(workspace);
      const relativePath = path.relative(normalizedWorkspace, normalizedTarget);
      if (
        normalizedTarget === normalizedWorkspace ||
        (relativePath && !relativePath.startsWith("..") && !path.isAbsolute(relativePath))
      ) {
        return normalizedWorkspace;
      }
    }
    return null;
  }

  private toRelativeWorkspacePath(workspaceRoot: string, targetPath: string): string {
    const relativePath = path.relative(workspaceRoot, path.resolve(targetPath));
    return relativePath.split(path.sep).join("/");
  }

  destroy(): void {
    const runtimes = Array.from(this.watchRuntimes.values());
    this.watchRuntimes.clear();
    for (const runtime of runtimes) {
      void this.disposeRuntime(runtime);
    }
  }

  // ---- watchers ----

  async watchWorkspace(workspacePath: string): Promise<void> {
    const normalized = path.resolve(workspacePath);
    if (!this.isPathAllowed(normalized)) {
      return;
    }

    const existing = this.watchRuntimes.get(normalized);
    if (existing) {
      existing.refCount += 1;
      return;
    }

    const runtime: WorkspaceWatchRuntime = {
      workspacePath: normalized,
      refCount: 1,
      contentWatcher: this.createContentWatcher(normalized),
      gitWatcher: null,
      gitWatchKey: null,
      debounceTimer: null,
      pendingKind: null,
      pendingSource: null,
      disposed: false,
    };
    this.watchRuntimes.set(normalized, runtime);
    await this.refreshGitWatcher(runtime);
  }

  async unwatchWorkspace(workspacePath: string): Promise<void> {
    const normalized = path.resolve(workspacePath);
    const runtime = this.watchRuntimes.get(normalized);
    if (!runtime) {
      return;
    }
    runtime.refCount -= 1;
    if (runtime.refCount > 0) {
      return;
    }
    this.watchRuntimes.delete(normalized);
    await this.disposeRuntime(runtime);
  }

  private createContentWatcher(workspacePath: string): FSWatcher {
    const watcher = watch(workspacePath, {
      ignoreInitial: true,
      atomic: true,
      followSymlinks: false,
      ignored: (watchPath: string) => this.shouldIgnoreContentWatchPath(watchPath),
      awaitWriteFinish: {
        stabilityThreshold: WATCH_STABILITY_THRESHOLD_MS,
        pollInterval: WATCH_POLL_INTERVAL_MS,
      },
    });

    watcher.on("all", (_eventName, targetPath: string) => {
      const runtime = this.watchRuntimes.get(workspacePath);
      if (!runtime || runtime.disposed) {
        return;
      }
      if (path.basename(path.normalize(targetPath)) === ".git") {
        void this.refreshGitWatcher(runtime);
        this.scheduleInvalidation(runtime, "full", "watcher");
        return;
      }
      this.scheduleInvalidation(runtime, "fs", "watcher");
    });

    watcher.on("error", (error: unknown) => {
      console.error(`[DaemonWorkspace] Content watcher error for ${workspacePath}:`, error);
    });

    return watcher;
  }

  private shouldIgnoreContentWatchPath(watchPath: string): boolean {
    const normalizedPath = path.normalize(watchPath);
    if (normalizedPath.includes(`${path.sep}.git${path.sep}`)) {
      return true;
    }
    const baseName = path.basename(normalizedPath);
    if (WATCH_IGNORED_DIRS.includes(baseName as (typeof WATCH_IGNORED_DIRS)[number])) {
      return true;
    }
    return WATCH_IGNORED_DIRS.some((segment) => normalizedPath.includes(`${path.sep}${segment}${path.sep}`));
  }

  private scheduleInvalidation(
    runtime: WorkspaceWatchRuntime,
    kind: WorkspaceInvalidationKind,
    source: WorkspaceInvalidationSource,
  ): void {
    if (runtime.disposed) {
      return;
    }
    if (!runtime.pendingKind || getInvalidationPriority(kind) >= getInvalidationPriority(runtime.pendingKind)) {
      runtime.pendingKind = kind;
      runtime.pendingSource = source;
    }
    if (runtime.debounceTimer) {
      clearTimeout(runtime.debounceTimer);
    }
    runtime.debounceTimer = setTimeout(() => {
      runtime.debounceTimer = null;
      const current = this.watchRuntimes.get(runtime.workspacePath);
      if (!current || current !== runtime || runtime.disposed) {
        return;
      }
      const payload: WorkspaceInvalidationEvent = {
        workspacePath: runtime.workspacePath,
        kind: runtime.pendingKind ?? kind,
        source: runtime.pendingSource ?? source,
      };
      runtime.pendingKind = null;
      runtime.pendingSource = null;
      this.eventPublisher.publish(workspaceInvalidatedEvent.name, { ...payload, version: Date.now() });
    }, WATCH_DEBOUNCE_MS);
  }

  private async refreshGitWatcher(runtime: WorkspaceWatchRuntime): Promise<void> {
    const metadata = await this.resolveGitWatchMetadata(runtime.workspacePath);
    if (runtime.disposed || this.watchRuntimes.get(runtime.workspacePath) !== runtime) {
      return;
    }
    const nextWatchKey = metadata ? metadata.paths.join("\0") : null;
    if (runtime.gitWatchKey === nextWatchKey) {
      return;
    }
    const previous = runtime.gitWatcher;
    runtime.gitWatcher = null;
    runtime.gitWatchKey = nextWatchKey;
    if (previous) {
      await previous.close();
    }
    if (!metadata) {
      return;
    }
    const gitWatcher = watch(metadata.paths, {
      ignoreInitial: true,
      atomic: true,
      followSymlinks: false,
      awaitWriteFinish: { stabilityThreshold: WATCH_STABILITY_THRESHOLD_MS, pollInterval: WATCH_POLL_INTERVAL_MS },
    });
    gitWatcher.on("all", () => {
      const current = this.watchRuntimes.get(runtime.workspacePath);
      if (!current || current !== runtime || runtime.disposed) {
        return;
      }
      this.scheduleInvalidation(runtime, "git", "watcher");
    });
    gitWatcher.on("error", (error: unknown) => {
      console.error(`[DaemonWorkspace] Git watcher error for ${runtime.workspacePath}:`, error);
    });
    if (runtime.disposed || this.watchRuntimes.get(runtime.workspacePath) !== runtime) {
      await gitWatcher.close();
      return;
    }
    runtime.gitWatcher = gitWatcher;
  }

  private async resolveGitWatchMetadata(
    workspacePath: string,
  ): Promise<{ repoRoot: string; paths: Array<string> } | null> {
    const repoRoot = await this.resolveGitWorkspace(workspacePath);
    if (!repoRoot) {
      return null;
    }
    const { headPath, indexPath, packedRefsPath, refsPath } = await Promise.allKeyed({
      headPath: this.resolveGitPath(workspacePath, "HEAD"),
      indexPath: this.resolveGitPath(workspacePath, "index"),
      packedRefsPath: this.resolveGitPath(workspacePath, "packed-refs"),
      refsPath: this.resolveGitPath(workspacePath, "refs"),
    });
    const paths = Array.from(
      new Set(
        [headPath, indexPath, packedRefsPath, refsPath].filter((value): value is string => typeof value === "string"),
      ),
    );
    if (paths.length === 0) {
      return null;
    }
    return { repoRoot, paths };
  }

  private async resolveGitPath(workspacePath: string, key: string): Promise<string | null> {
    try {
      const value = await execGit(workspacePath, ["rev-parse", "--git-path", key]);
      const resolved = value?.split(/\r?\n/)[0]?.trim();
      if (!resolved) {
        return null;
      }
      return path.isAbsolute(resolved)
        ? path.normalize(resolved)
        : path.normalize(path.resolve(workspacePath, resolved));
    } catch {
      return null;
    }
  }

  private async disposeRuntime(runtime: WorkspaceWatchRuntime): Promise<void> {
    runtime.disposed = true;
    if (runtime.debounceTimer) {
      clearTimeout(runtime.debounceTimer);
      runtime.debounceTimer = null;
    }
    const closures: Array<Promise<void>> = [runtime.contentWatcher.close()];
    if (runtime.gitWatcher) {
      closures.push(runtime.gitWatcher.close());
      runtime.gitWatcher = null;
    }
    await Promise.allSettled(closures);
  }

  // ---- directory reads ----

  async readDirectory(dirPath: string): Promise<Array<WorkspaceFileNode>> {
    if (!this.isPathAllowed(dirPath)) {
      return [];
    }
    return readDirectoryShallow(dirPath);
  }

  async expandDirectory(dirPath: string): Promise<Array<WorkspaceFileNode>> {
    if (!this.isPathAllowed(dirPath)) {
      return [];
    }
    return readDirectoryShallow(dirPath);
  }

  // ---- file preview ----

  async readFilePreview(filePath: string): Promise<WorkspaceFilePreview | null> {
    if (!this.isPathAllowed(filePath)) {
      return null;
    }
    let stats: fs.Stats;
    try {
      stats = fs.statSync(filePath);
      if (!stats.isFile()) {
        return null;
      }
    } catch {
      return null;
    }

    const normalizedPath = this.normalizePathForAccess(filePath);
    const workspaceRoot = this.getWorkspaceRootForPath(normalizedPath);
    const extension = path.extname(normalizedPath).toLowerCase();
    const mimeType = inferMimeType(normalizedPath);

    // Extension decides only the special preview kinds (markdown/html/pdf/svg/image).
    // For everything else (source, config, unknown), sniff the content: a NUL byte
    // in the leading bytes means binary; otherwise treat as text — default to text,
    // detect binary by content rather than an extension allowlist.
    const extensionKind = previewKindFromExtension(extension);
    let kind: WorkspaceFilePreviewKind;
    let content = "";
    let thumbnail: string | undefined;

    if (extensionKind === undefined) {
      const isBinary = await sniffFileBinary(filePath);
      kind = isBinary ? "binary" : "text";
      if (kind === "text") {
        try {
          content = await Bun.file(filePath).text();
        } catch {
          content = "";
        }
      }
    } else {
      kind = extensionKind;
      if (kind === "markdown") {
        try {
          content = await Bun.file(filePath).text();
        } catch {
          content = "";
        }
      } else if (kind === "image") {
        try {
          content = Buffer.from(await Bun.file(filePath).bytes()).toString("base64");
          thumbnail = content;
        } catch {
          content = "";
        }
      }
    }

    const metadata: WorkspaceFileMetadata = {
      fileName: path.basename(normalizedPath),
      fileSize: stats.size,
      fileCreated: stats.birthtime,
      fileModified: stats.mtime,
    };

    return {
      path: normalizedPath,
      relativePath: workspaceRoot ? this.toRelativeWorkspacePath(workspaceRoot, normalizedPath) : normalizedPath,
      name: path.basename(normalizedPath),
      mimeType,
      kind,
      content,
      previewUrl: this.resolvePreviewUrl(normalizedPath, kind, workspaceRoot),
      thumbnail,
      language: inferLanguage(normalizedPath, kind),
      metadata,
    };
  }

  private resolvePreviewUrl(
    normalizedPath: string,
    kind: WorkspaceFilePreviewKind,
    _workspaceRoot: string | null,
  ): string | undefined {
    if (kind !== "html" && kind !== "pdf" && kind !== "svg") {
      return undefined;
    }
    return `${this.baseUrl}/api/v1/workspace/preview?path=${encodeURIComponent(normalizedPath)}`;
  }

  async resolveMarkdownLinkedFile(
    input: ResolveMarkdownLinkedFileInput,
  ): Promise<WorkspaceLinkedFileResolution | null> {
    const resolvedPath = this.resolveMarkdownLinkedPath(input);
    if (!resolvedPath) {
      return null;
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolvedPath);
    } catch {
      return null;
    }
    if (!stat.isFile()) {
      return null;
    }
    // Authorize the resolved file for subsequent preview/open reads, even when it
    // lives outside a registered workspace (e.g. a chat link to another project).
    const normalizedPath = this.authorizeExactFile(resolvedPath);
    const workspaceRoot = this.getWorkspaceRootForPath(normalizedPath);
    return {
      path: normalizedPath,
      name: path.basename(normalizedPath),
      relativePath: workspaceRoot ? this.toRelativeWorkspacePath(workspaceRoot, normalizedPath) : normalizedPath,
      workspaceRoot,
    };
  }

  private resolveMarkdownLinkedPath(input: ResolveMarkdownLinkedFileInput): string | null {
    const rawHref = stripMarkdownLinkDecorators(input.href);
    if (!rawHref) {
      return null;
    }
    if (rawHref.startsWith("file://")) {
      try {
        return this.normalizePathForAccess(fileURLToPath(rawHref));
      } catch {
        return null;
      }
    }
    if (rawHref.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(rawHref)) {
      return this.normalizePathForAccess(rawHref);
    }
    const sourceFilePath = input.sourceFilePath?.trim() || null;
    const workspacePath = input.workspacePath?.trim() || null;
    const baseDir = sourceFilePath ? path.dirname(sourceFilePath) : workspacePath ? workspacePath : null;
    if (!baseDir) {
      return null;
    }
    return this.normalizePathForAccess(path.resolve(baseDir, rawHref));
  }

  // ---- file editing ----

  async readFileText(filePath: string): Promise<{ content: string | null; exists: boolean }> {
    if (!this.isPathAllowed(filePath)) {
      return { content: null, exists: false };
    }
    let stats: fs.Stats;
    try {
      stats = fs.statSync(filePath);
    } catch {
      return { content: null, exists: false };
    }
    if (!stats.isFile()) {
      return { content: null, exists: true };
    }
    if (stats.size > READ_TEXT_MAX_BYTES) {
      return { content: null, exists: true };
    }
    try {
      const bytes = await Bun.file(filePath).bytes();
      if (looksBinary(bytes)) {
        return { content: null, exists: true };
      }
      return { content: Buffer.from(bytes).toString("utf8"), exists: true };
    } catch (error) {
      console.error(`[DaemonWorkspace] Failed to read file text: ${filePath}`, error);
      return { content: null, exists: true };
    }
  }

  async writeFile(filePath: string, content: string): Promise<void> {
    if (!this.isPathWithinRegisteredWorkspace(filePath)) {
      throw new Error(`[DaemonWorkspace] Unauthorized write: ${filePath}`);
    }
    const normalizedPath = path.resolve(filePath);
    await fsp.mkdir(path.dirname(normalizedPath), { recursive: true });
    await Bun.write(normalizedPath, content);
  }

  async createEntry(parentDir: string, name: string, isDirectory: boolean): Promise<string> {
    if (!isSafeEntryName(name)) {
      throw new Error(`[DaemonWorkspace] Invalid entry name: ${name}`);
    }
    if (!this.isPathWithinRegisteredWorkspace(parentDir)) {
      throw new Error(`[DaemonWorkspace] Unauthorized parent: ${parentDir}`);
    }
    const targetPath = path.join(path.resolve(parentDir), name);
    if (!this.isPathWithinRegisteredWorkspace(targetPath)) {
      throw new Error(`[DaemonWorkspace] Unauthorized entry path: ${targetPath}`);
    }
    if (isDirectory) {
      await fsp.mkdir(targetPath, { recursive: false });
    } else {
      await Bun.write(targetPath, "");
    }
    return targetPath;
  }

  async deletePath(targetPath: string): Promise<void> {
    if (!this.isPathWithinRegisteredWorkspace(targetPath)) {
      throw new Error(`[DaemonWorkspace] Unauthorized path: ${targetPath}`);
    }
    await fsp.rm(path.resolve(targetPath), { recursive: true, force: false });
  }

  async renameOrMovePath(fromPath: string, toPath: string): Promise<string> {
    if (!this.isPathWithinRegisteredWorkspace(fromPath)) {
      throw new Error(`[DaemonWorkspace] Unauthorized source: ${fromPath}`);
    }
    if (!this.isPathWithinRegisteredWorkspace(toPath)) {
      throw new Error(`[DaemonWorkspace] Unauthorized target: ${toPath}`);
    }
    const resolvedTo = path.resolve(toPath);
    await fsp.mkdir(path.dirname(resolvedTo), { recursive: true });
    await fsp.rename(path.resolve(fromPath), resolvedTo);
    return resolvedTo;
  }

  // ---- git ----

  async getGitStatus(workspacePath: string): Promise<WorkspaceGitState | null> {
    if (!this.isPathAllowed(workspacePath)) {
      return null;
    }
    const repoRoot = await this.resolveGitWorkspace(workspacePath);
    if (!repoRoot) {
      return null;
    }
    try {
      const output = await execGit(workspacePath, ["status", "--porcelain=v1", "--branch"]);
      if (output == null) {
        return null;
      }
      const lines = output.split(/\r?\n/).filter(Boolean);
      const branchLine = lines.find((line) => line.startsWith("##"));
      const branchSummary = parseBranchSummary(branchLine ?? "");
      const changes: Array<WorkspaceGitFileChange> = lines
        .filter((line) => !line.startsWith("##"))
        .map((line) => {
          const stagedStatus = line[0] && line[0] !== " " ? line[0] : null;
          const unstagedStatus = line[1] && line[1] !== " " ? line[1] : null;
          const rawPath = line.slice(3);
          const [previousPathPart, currentPathPart] = rawPath.includes(" -> ")
            ? rawPath.split(" -> ")
            : [null, rawPath];
          const currentRelativePath = normalizeGitPath(currentPathPart ?? rawPath);
          const previousPath = previousPathPart ? normalizeGitPath(previousPathPart) : null;
          return {
            path: path.resolve(repoRoot, currentRelativePath),
            relativePath: currentRelativePath,
            previousPath,
            stagedStatus,
            unstagedStatus,
            type: resolveGitChangeType(stagedStatus, unstagedStatus),
          };
        });
      return {
        workspacePath: repoRoot,
        branch: branchSummary.branch,
        ahead: branchSummary.ahead,
        behind: branchSummary.behind,
        changes,
      };
    } catch (error) {
      console.warn(`[DaemonWorkspace] Failed git status for ${workspacePath}`, error);
      return null;
    }
  }

  async getGitDiff(workspacePath: string, filePath?: string): Promise<WorkspaceGitDiff | null> {
    if (!this.isPathAllowed(workspacePath)) {
      return null;
    }
    if (filePath && !this.isPathAllowed(filePath)) {
      return null;
    }
    const repoRoot = await this.resolveGitWorkspace(workspacePath);
    if (!repoRoot) {
      return null;
    }
    const relativePath = filePath ? this.toRelativeWorkspacePath(repoRoot, filePath) : null;
    const fileArgs = relativePath ? ["--", relativePath] : [];
    try {
      const { staged, unstaged } = await Promise.allKeyed({
        staged: this.runGitDiff(workspacePath, ["--cached", ...fileArgs]),
        unstaged: this.runGitDiff(workspacePath, fileArgs),
      });
      // `git diff` omits untracked files, so new files are synthesized as added:
      // always for the full diff, and for a selection git has no changes for
      // (a new file, or a new folder, which `git status` lists as one entry).
      const untracked =
        relativePath && (staged || unstaged)
          ? { patch: "", omittedFiles: 0 }
          : await this.readUntrackedDiffs(workspacePath, fileArgs);
      return {
        workspacePath: repoRoot,
        filePath: filePath ? path.resolve(filePath) : null,
        relativePath,
        staged,
        unstaged: unstaged + untracked.patch,
        omittedFiles: untracked.omittedFiles,
      };
    } catch (error) {
      console.warn(`[DaemonWorkspace] Failed git diff for ${workspacePath}`, error);
      return null;
    }
  }

  /** Patch text as git prints it: trimming would drop a hunk's trailing blank context line. */
  private async runGitDiff(workspacePath: string, args: Array<string>): Promise<string> {
    const result = await execFileAsync("git", ["diff", "--find-renames", ...args], {
      cwd: workspacePath,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    });
    return result.stdout;
  }

  /** Untracked files as "added" diffs, up to the file and size limits; `omittedFiles` counts the rest. */
  private async readUntrackedDiffs(
    workspacePath: string,
    pathArgs: Array<string>,
  ): Promise<{ patch: string; omittedFiles: number }> {
    try {
      const listing = await execGit(workspacePath, ["ls-files", "--others", "--exclude-standard", "-z", ...pathArgs]);
      const files = (listing ?? "").split("\0").filter(Boolean);
      const candidates = files.slice(0, UNTRACKED_DIFF_MAX_FILES);
      const sizes = await Promise.all(
        candidates.map((file) =>
          fsp.stat(path.resolve(workspacePath, file)).then(
            (stats) => stats.size,
            () => 0,
          ),
        ),
      );
      let remainingBytes = UNTRACKED_DIFF_MAX_BYTES;
      const included = candidates.filter((_, index) => {
        if (sizes[index] > remainingBytes) {
          return false;
        }
        remainingBytes -= sizes[index];
        return true;
      });
      const diffs = await Promise.all(included.map((file) => this.runGitDiffNoIndex(workspacePath, file)));
      return {
        patch: diffs
          .filter(Boolean)
          .map((diff) => `${diff}\n`)
          .join(""),
        omittedFiles: files.length - included.length,
      };
    } catch (error) {
      console.warn(`[DaemonWorkspace] Failed to enumerate untracked files for ${workspacePath}`, error);
      return { patch: "", omittedFiles: 0 };
    }
  }

  private async runGitDiffNoIndex(workspacePath: string, relativePath: string): Promise<string> {
    const normalize = (raw: string): string => {
      let output = raw.trimEnd();
      // `git diff --no-index` does not emit a "new file mode" marker (it compares
      // two arbitrary paths, not a repo add). Inject one so diff renderers classify
      // the untracked file as added (and show the new-file icon / all-add coloring).
      if (output.startsWith("diff --git") && !/^[^\n]*\nnew file mode/m.test(output)) {
        output = output.replace(/^(diff --git [^\n]*)/, "$1\nnew file mode 100644");
      }
      return output;
    };
    try {
      const result = await execFileAsync("git", ["diff", "--no-index", "--", "/dev/null", relativePath], {
        cwd: workspacePath,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      });
      return normalize(result.stdout);
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code?: number }).code === 1 &&
        "stdout" in error &&
        typeof (error as { stdout?: unknown }).stdout === "string"
      ) {
        return normalize((error as { stdout: string }).stdout);
      }
      return "";
    }
  }

  private async resolveGitWorkspace(workspacePath: string): Promise<string | null> {
    try {
      const repoRoot = await execGit(workspacePath, ["rev-parse", "--show-toplevel"]);
      return repoRoot?.split(/\r?\n/)[0]?.trim() || null;
    } catch {
      return null;
    }
  }

  // ---- git worktrees (t3code-style isolated agent checkouts) ----

  /**
   * Run git expecting success and surface git's own error detail on failure
   * (unlike `execGit`, which only swallows a missing git binary).
   */
  private async runGitStrict(workspacePath: string, args: Array<string>): Promise<string> {
    try {
      const result = await execFileAsync("git", args, {
        cwd: workspacePath,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      });
      return result.stdout.trimEnd();
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code?: unknown }).code === "ENOENT"
      ) {
        throw new Error("git binary not found on PATH");
      }
      const detail =
        (typeof error === "object" && error !== null
          ? String((error as { stderr?: unknown }).stderr ?? (error as { message?: unknown }).message ?? "")
          : String(error)
        ).trim() || `git ${args[0]} failed`;
      throw new Error(detail);
    }
  }

  /**
   * Best-effort git query: returns null on any failure (missing binary,
   * non-zero exit) for optional lookups such as `symbolic-ref origin/HEAD`
   * that legitimately fail in repos without remotes.
   */
  private async tryGit(workspacePath: string, args: Array<string>): Promise<string | null> {
    try {
      return await this.runGitStrict(workspacePath, args);
    } catch {
      return null;
    }
  }

  /** Resolve a revision to a commit SHA, or null when it does not exist. */
  private async revParseCommit(workspacePath: string, revision: string): Promise<string | null> {
    try {
      const output = await this.runGitStrict(workspacePath, ["rev-parse", "--verify", `${revision}^{commit}`]);
      return output.split(/\r?\n/)[0]?.trim() || null;
    } catch {
      return null;
    }
  }

  private parseWorktreeList(output: string): Array<WorkspaceGitWorktree> {
    const parsed: Array<{ path: string; head: string; branch: string | null }> = [];
    let current: { path: string; head: string; branch: string | null } | null = null;
    const flush = () => {
      if (current) {
        parsed.push(current);
      }
      current = null;
    };
    for (const rawLine of output.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (!line) {
        flush();
        continue;
      }
      if (line.startsWith("worktree ")) {
        flush();
        current = { path: line.slice("worktree ".length), head: "", branch: null };
      } else if (current) {
        if (line.startsWith("HEAD ")) {
          current.head = line.slice("HEAD ".length);
        } else if (line.startsWith("branch ")) {
          current.branch = line.slice("branch ".length).replace(/^refs\/heads\//, "");
        }
      }
    }
    flush();
    // The first entry in `git worktree list` output is always the main worktree.
    const managedRoot = path.resolve(this.worktreesRootDir);
    return parsed.map((entry, index) => {
      const resolvedPath = path.resolve(entry.path);
      // Only daemon-created worktrees (under the managed root) are exposed as
      // managed: they are the only ones removable via the worktree routes.
      const relative = path.relative(managedRoot, resolvedPath);
      const isManaged = index !== 0 && relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
      return {
        path: resolvedPath,
        branch: entry.branch,
        head: entry.head,
        isMain: index === 0,
        isManaged,
      };
    });
  }

  /**
   * Repository + branch for a session project dir (docs/features/project-settings).
   * The caller must only pass directories the daemon already trusts (session
   * project dirs); this skips the registered-workspace gate on purpose. The
   * worktree entry that contains the path (longest prefix) decides the branch;
   * a linked worktree's project is the main worktree.
   */
  async describeCheckout(
    checkoutPath: string,
  ): Promise<{ repoRoot: string | null; isLinkedWorktree: boolean; branch: string | null }> {
    const none = { repoRoot: null, isLinkedWorktree: false, branch: null };
    try {
      if (!fs.existsSync(checkoutPath) || !fs.statSync(checkoutPath).isDirectory()) {
        return none;
      }
      const output = await execGit(checkoutPath, ["worktree", "list", "--porcelain"]);
      if (output == null) {
        return none;
      }
      const entries = this.parseWorktreeList(output);
      const main = entries.find((entry) => entry.isMain);
      if (!main) {
        return none;
      }
      const containing = entries
        .filter((entry) => isProjectPathWithin(checkoutPath, entry.path))
        .sort((a, b) => normalizeProjectKey(b.path).length - normalizeProjectKey(a.path).length)[0];
      if (!containing) {
        return none;
      }
      return { repoRoot: main.path, isLinkedWorktree: !containing.isMain, branch: containing.branch };
    } catch {
      return none;
    }
  }

  async listGitWorktrees(workspacePath: string): Promise<Array<WorkspaceGitWorktree>> {
    if (!this.isPathAllowed(workspacePath)) {
      return [];
    }
    const repoRoot = await this.resolveGitWorkspace(workspacePath);
    if (!repoRoot) {
      return [];
    }
    try {
      const output = await execGit(repoRoot, ["worktree", "list", "--porcelain"]);
      if (output == null) {
        return [];
      }
      return this.parseWorktreeList(output);
    } catch (error) {
      console.warn(`[DaemonWorkspace] Failed git worktree list for ${workspacePath}`, error);
      return [];
    }
  }

  async listGitBranches(
    workspacePath: string,
  ): Promise<{ isRepo: boolean; defaultBranch: string | null; branches: Array<WorkspaceGitBranch> }> {
    if (!this.isPathAllowed(workspacePath)) {
      return { isRepo: false, defaultBranch: null, branches: [] };
    }
    const repoRoot = await this.resolveGitWorkspace(workspacePath);
    if (!repoRoot) {
      return { isRepo: false, defaultBranch: null, branches: [] };
    }
    try {
      // Run against the main checkout (repo root) so `%(HEAD)` reflects the
      // user's checked-out branch, not some worktree.
      const { refsOutput, worktrees } = await Promise.allKeyed({
        refsOutput: execGit(repoRoot, ["for-each-ref", "--format=%(refname)%09%(HEAD)", "refs/heads", "refs/remotes"]),
        worktrees: this.listGitWorktrees(repoRoot),
      });
      if (refsOutput == null) {
        return { isRepo: false, defaultBranch: null, branches: [] };
      }

      const branchToWorktreePath = new Map<string, string>();
      for (const worktree of worktrees) {
        if (worktree.branch && !worktree.isMain) {
          branchToWorktreePath.set(worktree.branch, worktree.path);
        }
      }

      let defaultBranch: string | null = null;
      const originHead = await this.tryGit(repoRoot, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
      if (originHead && originHead.startsWith("origin/")) {
        defaultBranch = originHead.slice("origin/".length).trim();
      }

      const branches: Array<WorkspaceGitBranch> = [];
      let headBranch: string | null = null;
      for (const line of refsOutput.split(/\r?\n/).filter(Boolean)) {
        const [refname, headMarker] = line.split("\t");
        if (!refname) {
          continue;
        }
        let kind: "local" | "remote";
        let name: string;
        if (refname.startsWith("refs/heads/")) {
          kind = "local";
          name = refname.slice("refs/heads/".length);
        } else if (refname.startsWith("refs/remotes/")) {
          kind = "remote";
          name = refname.slice("refs/remotes/".length);
        } else {
          continue;
        }
        // Skip symbolic remote HEAD placeholders (e.g. `origin/HEAD`).
        if (name.endsWith("/HEAD")) {
          continue;
        }
        const isHead = headMarker === "*";
        if (isHead && kind === "local") {
          headBranch = name;
        }
        branches.push({
          name,
          kind,
          isDefault: false,
          isHead,
          worktreePath: kind === "local" ? (branchToWorktreePath.get(name) ?? null) : null,
        });
      }

      if (!defaultBranch) {
        defaultBranch = headBranch;
      }
      for (const branch of branches) {
        if (!defaultBranch) {
          break;
        }
        if (branch.name === defaultBranch) {
          branch.isDefault = true;
        }
        if (branch.kind === "remote" && branch.name === `origin/${defaultBranch}`) {
          branch.isDefault = true;
        }
      }

      // Remote-tracking refs first (the worktree flow prefers origin-based
      // start points), then local branches; alphabetical within each group.
      branches.sort((a, b) => {
        if (a.kind !== b.kind) {
          return a.kind === "remote" ? -1 : 1;
        }
        return a.name.localeCompare(b.name);
      });

      return { isRepo: true, defaultBranch, branches };
    } catch (error) {
      console.warn(`[DaemonWorkspace] Failed git branch list for ${workspacePath}`, error);
      return { isRepo: false, defaultBranch: null, branches: [] };
    }
  }

  private validateGitRefName(candidate: string, label: string): string {
    const trimmed = candidate.trim();
    if (
      !trimmed ||
      trimmed.startsWith("-") ||
      trimmed.includes("..") ||
      trimmed.endsWith("/") ||
      trimmed.endsWith(".") ||
      trimmed.endsWith(".lock") ||
      /[\\\s~^:?*[\]]/.test(trimmed) ||
      !/^[\w./-]+$/.test(trimmed)
    ) {
      throw new Error(`Invalid ${label}: ${candidate}`);
    }
    return trimmed;
  }

  async createGitWorktree(input: {
    workspacePath: string;
    baseBranch: string;
    fromRemote: boolean;
    branchName?: string;
  }): Promise<WorkspaceGitWorktreeCreation> {
    const { workspacePath, baseBranch, fromRemote } = input;
    if (!this.isPathWithinRegisteredWorkspace(workspacePath)) {
      throw new Error(`[DaemonWorkspace] Unauthorized workspace: ${workspacePath}`);
    }
    const repoRoot = await this.resolveGitWorkspace(workspacePath);
    if (!repoRoot) {
      throw new Error(`Not a git repository: ${workspacePath}`);
    }

    const baseBranchName = this.validateGitRefName(baseBranch, "base branch name");
    const branchName = this.validateGitRefName(
      input.branchName?.trim() || `argos/${randomBytes(4).toString("hex")}`,
      "branch name",
    );

    // Resolve the start point. The current checkout is never consulted: the
    // start point is always the named base ref, or (fromRemote) the fetched
    // `origin/<baseBranch>` tip pinned to its commit SHA — the t3code
    // "start from origin" behavior.
    let startPoint = baseBranchName;
    if (fromRemote) {
      const remotes = await this.tryGit(repoRoot, ["remote"]);
      const hasOrigin = (remotes ?? "")
        .split(/\r?\n/)
        .map((remote) => remote.trim())
        .filter(Boolean)
        .includes("origin");
      if (hasOrigin) {
        await this.runGitStrict(repoRoot, ["fetch", "--quiet", "--no-tags", "origin"]);
        const remoteSha = await this.revParseCommit(repoRoot, `refs/remotes/origin/${baseBranchName}`);
        if (remoteSha) {
          startPoint = remoteSha;
        }
        // No `origin` remote or missing remote branch: fall back to the local
        // base branch (t3code falls back rather than failing the bootstrap).
      }
    }
    if (startPoint === baseBranchName) {
      const exists =
        (await this.revParseCommit(repoRoot, `refs/heads/${baseBranchName}`)) ??
        (await this.revParseCommit(repoRoot, `refs/remotes/${baseBranchName}`)) ??
        (fromRemote ? await this.revParseCommit(repoRoot, baseBranchName) : null);
      if (!exists) {
        throw new Error(`Branch not found: ${baseBranchName}`);
      }
    }

    // Server-derived target under the daemon worktrees root: never inside the
    // user's repository, and namespaced so same-named repos never collide.
    const repoName = path.basename(repoRoot);
    const repoKey = createHash("sha1").update(repoRoot.toLowerCase()).digest("hex").slice(0, 6);
    const worktreePath = path.join(
      this.worktreesRootDir,
      `${repoName}-${repoKey}`,
      branchName.replaceAll(/[/\\]/g, "-"),
    );
    if (fs.existsSync(worktreePath)) {
      throw new Error(`Worktree path already exists: ${worktreePath}`);
    }
    await fsp.mkdir(path.dirname(worktreePath), { recursive: true });

    // `worktree add -b <branch> <path> <startPoint>` checks out the start
    // point into the new directory only — the main checkout is untouched.
    await this.runGitStrict(repoRoot, ["worktree", "add", "-b", branchName, worktreePath, startPoint]);
    await this.registerWorkspace(worktreePath);

    return { worktreePath, branch: branchName, baseRef: startPoint };
  }

  async removeGitWorktree(input: {
    workspacePath: string;
    worktreePath: string;
    force: boolean;
    deleteBranch: boolean;
  }): Promise<void> {
    const { workspacePath, worktreePath, force, deleteBranch } = input;
    if (!this.isPathWithinRegisteredWorkspace(workspacePath)) {
      throw new Error(`[DaemonWorkspace] Unauthorized workspace: ${workspacePath}`);
    }
    const repoRoot = await this.resolveGitWorkspace(workspacePath);
    if (!repoRoot) {
      throw new Error(`Not a git repository: ${workspacePath}`);
    }

    const worktrees = await this.listGitWorktrees(repoRoot);
    const targetPath = path.resolve(worktreePath);
    const entry = worktrees.find((worktree) => path.resolve(worktree.path) === targetPath);
    if (!entry) {
      throw new Error(`Not a registered worktree of this repository: ${targetPath}`);
    }
    if (entry.isMain) {
      throw new Error("The repository's main worktree cannot be removed.");
    }
    // Containment: this route may only remove worktrees the daemon itself
    // created (under the managed root). User-owned checkouts belonging to the
    // repository must never be deletable through it.
    const managedRoot = path.resolve(this.worktreesRootDir);
    const relative = path.relative(managedRoot, targetPath);
    const isManaged = relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
    if (!isManaged) {
      throw new Error(
        `Refusing to remove worktree outside the daemon-managed worktrees root (${managedRoot}): ${targetPath}`,
      );
    }

    if (deleteBranch && entry.branch) {
      const headBranch = await this.tryGit(repoRoot, ["symbolic-ref", "--short", "HEAD"]);
      if (entry.branch === headBranch) {
        throw new Error(`Branch '${entry.branch}' is checked out in the main worktree; refusing to delete.`);
      }
      const originHead = await this.tryGit(repoRoot, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
      if (originHead && entry.branch === originHead.replace(/^origin\//, "").trim()) {
        throw new Error(`Branch '${entry.branch}' is the repository's default branch; refusing to delete.`);
      }
    }

    const args = ["worktree", "remove"];
    if (force) {
      args.push("--force");
    }
    args.push(targetPath);
    await this.runGitStrict(repoRoot, args);
    try {
      await this.runGitStrict(repoRoot, ["worktree", "prune"]);
    } catch {
      // prune is best-effort cleanup of stale metadata
    }
    if (deleteBranch && entry.branch) {
      await this.runGitStrict(repoRoot, ["branch", "-D", entry.branch]);
    }
    await this.unregisterWorkspace(targetPath);
  }

  // ---- search ----

  async searchFiles(workspacePath: string, query: string): Promise<Array<WorkspaceFileNode>> {
    if (!this.isPathWithinRegisteredWorkspace(workspacePath) || !query.trim()) {
      return [];
    }
    const results: Array<WorkspaceFileNode> = [];
    const needle = query.toLowerCase();
    const visited = new Set<string>();
    await this.collectSearchMatches(path.resolve(workspacePath), needle, "", results, SEARCH_MAX_RESULTS, visited);
    return results;
  }

  private async collectSearchMatches(
    dirPath: string,
    needle: string,
    relativePrefix: string,
    results: Array<WorkspaceFileNode>,
    limit: number,
    visited: Set<string>,
  ): Promise<void> {
    if (results.length >= limit) {
      return;
    }
    // Cycle guard: track visited real paths so a symlink loop can't exhaust CPU/IO.
    let resolvedDir: string;
    try {
      resolvedDir = this.normalizePathForAccess(dirPath);
    } catch {
      return;
    }
    const key = `${resolvedDir}\0`;
    if (visited.has(key)) {
      return;
    }
    visited.add(key);

    let names: Array<string>;
    try {
      names = (await fsp.readdir(dirPath)) as Array<string>;
    } catch {
      return;
    }
    for (const name of names) {
      if (results.length >= limit) {
        return;
      }
      if (name.startsWith(".") || WATCH_IGNORED_DIRS.includes(name as (typeof WATCH_IGNORED_DIRS)[number])) {
        continue;
      }
      const childPath = path.join(dirPath, name);
      // Use lstat to detect symlinks: don't follow them (avoids escaping the
      // workspace via a symlinked directory or traversing external/ancestor dirs).
      let lstat: fs.Stats;
      try {
        lstat = await fsp.lstat(childPath);
      } catch {
        continue;
      }
      if (lstat.isSymbolicLink()) {
        continue;
      }
      const isDirectory = lstat.isDirectory();
      const relativePath = relativePrefix ? `${relativePrefix}/${name}` : name;
      if (name.toLowerCase().includes(needle)) {
        results.push({ name, path: childPath, isDirectory });
      }
      if (isDirectory) {
        await this.collectSearchMatches(childPath, needle, relativePath, results, limit, visited);
      }
    }
  }

  // ---- desktop-only (not supported on the daemon) ----

  async revealFileInFolder(): Promise<void> {
    throw new Error("workspace.revealFileInFolder is desktop-only");
  }

  async openFile(): Promise<void> {
    throw new Error("workspace.openFile is desktop-only");
  }
}

// ---- pure helpers (ported from the desktop presenter) ----

const IGNORED_PATTERNS = new Set([
  "node_modules",
  ".git",
  ".DS_Store",
  "dist",
  "build",
  "__pycache__",
  ".venv",
  "venv",
  ".idea",
  ".vscode",
  ".cache",
  "coverage",
  ".next",
  ".nuxt",
  "out",
  ".turbo",
]);

async function readDirectoryShallow(dirPath: string): Promise<Array<WorkspaceFileNode>> {
  try {
    // Plain readdir + stat per entry. Bun's `readdir({ withFileTypes })` /
    // Dirent helpers are less reliable than Node's, so mirror the daemon's
    // existing browseDirectory pattern instead.
    const names = (await fsp.readdir(dirPath)) as Array<string>;
    const nodes: Array<WorkspaceFileNode> = [];
    for (const name of names) {
      if (IGNORED_PATTERNS.has(name) || name.startsWith(".")) {
        continue;
      }
      const childPath = path.join(dirPath, name);
      let isDirectory = false;
      try {
        isDirectory = (await fsp.stat(childPath)).isDirectory();
      } catch {
        continue;
      }
      nodes.push({ name, path: childPath, isDirectory });
    }
    return nodes.sort((a, b) =>
      a.isDirectory !== b.isDirectory ? (a.isDirectory ? -1 : 1) : a.name.localeCompare(b.name),
    );
  } catch (error) {
    console.error(`[DaemonWorkspace] Failed to read directory ${dirPath}`, error);
    return [];
  }
}

function inferMimeType(filePath: string): string {
  const extension = path.extname(filePath).slice(1).toLowerCase();
  return MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
}

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".avif"]);

/**
 * Resolve the special preview kinds purely from extension (bespoke rendering:
 * markdown, html iframe, pdf, svg, image). Returns `undefined` for everything
 * else — text-vs-binary is decided by content sniffing (see sniffFileBinary).
 */
function previewKindFromExtension(extension: string): WorkspaceFilePreviewKind | undefined {
  if (extension === ".md" || extension === ".markdown" || extension === ".mdx") {
    return "markdown";
  }
  if (extension === ".html" || extension === ".htm") {
    return "html";
  }
  if (extension === ".pdf") {
    return "pdf";
  }
  if (extension === ".svg") {
    return "svg";
  }
  if (IMAGE_EXTENSIONS.has(extension)) {
    return "image";
  }
  return undefined;
}

/**
 * Detect a binary file by scanning its leading bytes for a NUL byte. Reads only
 * the first chunk so large binaries stay cheap.
 */
async function sniffFileBinary(filePath: string): Promise<boolean> {
  try {
    const prefix = await Bun.file(filePath).slice(0, BINARY_SNIFF_BYTES).bytes();
    return looksBinary(prefix);
  } catch {
    return true;
  }
}

function inferLanguage(filePath: string, kind: WorkspaceFilePreviewKind): string | null {
  if (kind === "markdown") {
    return "markdown";
  }
  if (kind === "html") {
    return "html";
  }
  if (kind === "svg") {
    return "svg";
  }
  if (kind !== "text") {
    return null;
  }
  return path.extname(filePath).slice(1).toLowerCase() || null;
}

function looksBinary(buffer: Uint8Array): boolean {
  const scanLength = Math.min(buffer.length, BINARY_SNIFF_BYTES);
  for (let index = 0; index < scanLength; index += 1) {
    if (buffer[index] === 0) {
      return true;
    }
  }
  return false;
}

function isSafeEntryName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") {
    return false;
  }
  if (trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes(path.sep) || trimmed.includes("\0")) {
    return false;
  }
  return true;
}

function stripMarkdownLinkDecorators(href: string): string {
  const trimmed = href.trim();
  const queryIndex = trimmed.indexOf("?");
  const hashIndex = trimmed.indexOf("#");
  const firstDecoratorIndex = [queryIndex, hashIndex].filter((index) => index >= 0).sort((a, b) => a - b)[0];
  if (firstDecoratorIndex == null) {
    return trimmed;
  }
  return trimmed.slice(0, firstDecoratorIndex);
}

function normalizeGitPath(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function resolveGitChangeType(stagedStatus: string | null, unstagedStatus: string | null): WorkspaceGitChangeType {
  const status = stagedStatus || unstagedStatus || "?";
  switch (status) {
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    case "C":
      return "copied";
    case "?":
      return "untracked";
    case "!":
      return "ignored";
    case "U":
      return "unmerged";
    default:
      return "modified";
  }
}

function parseBranchSummary(summary: string): { branch: string | null; ahead: number; behind: number } {
  const trimmed = summary.replace(/^##\s*/, "").trim();
  if (!trimmed) {
    return { branch: null, ahead: 0, behind: 0 };
  }
  const branchToken = trimmed.split(" ")[0] || "";
  const branchName = branchToken.split("...")[0];
  const aheadMatch = trimmed.match(/ahead (\d+)/);
  const behindMatch = trimmed.match(/behind (\d+)/);
  return {
    branch: branchName === "HEAD" || branchName === "(no" ? null : branchName,
    ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
    behind: behindMatch ? Number(behindMatch[1]) : 0,
  };
}
