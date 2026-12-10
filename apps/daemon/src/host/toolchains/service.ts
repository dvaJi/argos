import { chmodSync, existsSync, linkSync, symlinkSync } from "node:fs";
import fs from "node:fs";
import path from "node:path";
import { INSTALLABLE_TOOLCHAINS, TOOLCHAIN_NAMES } from "@argos/shared-contracts/routes";
import type { InstallableToolchain, ToolchainName, ToolchainStatus } from "@argos/shared-contracts/routes";
import { archiveFor, pinFor } from "./catalog";
import { findManagedPython, installPythonWithUv, installToolchain } from "./install";
import { binDirFor, resolveDerivedToolchain } from "./locate";
import { loadState, saveState } from "./state";
import type { InstallProgress, ResolvedToolchain, ToolchainSourceEntry, ToolchainStateFile } from "./types";

/**
 * One resolver for external runtimes. Consumers (ACP launch, MCP stdio, the
 * daemon's own git calls) must resolve tools only through this service.
 * Explicit user choices (custom path, explicit unconfigured) persist; derived
 * sources are computed on demand. See docs/features/managed-toolchains.
 */

export interface ToolchainServiceDeps {
  dataDir: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  /** Injectable version probe for tests. */
  probeVersion?: (binaryPath: string) => Promise<string | null>;
  now?: () => number;
  /**
   * Keep this env's PATH prefixed with the resolved bin dirs, so code that
   * spawns `git`/`node`/… by name (the daemon itself) uses the same tools.
   * The daemon passes `process.env`; detection always uses the PATH captured
   * at construction, so exported dirs never masquerade as "system" installs.
   *
   * Caveat: Bun's own `Bun.spawn`/`Bun.which` ignore runtime PATH edits
   * unless given `env` explicitly. `node:child_process` and spawns that pass
   * `{ ...process.env }` (git in workspace/project import, the pi worker)
   * pick the exported PATH up.
   */
  exportPathTo?: NodeJS.ProcessEnv;
}

type ManagedTool = InstallableToolchain;

/** Which toolchain serves a spawned command name. */
const COMMAND_TOOL: Record<string, ToolchainName> = {
  node: "node",
  npm: "node",
  npx: "node",
  uv: "uv",
  uvx: "uv",
  python: "python",
  python3: "python",
  bun: "bun",
  bunx: "bun",
  git: "git",
};

const EXE = (name: string): string => (process.platform === "win32" ? `${name}.exe` : name);

function pathKey(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
}

export class ToolchainService {
  private readonly dataDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchImpl: typeof fetch;
  private readonly probeVersionImpl: (binaryPath: string) => Promise<string | null>;
  private readonly now: () => number;
  private readonly exportTarget: NodeJS.ProcessEnv | null;
  private readonly basePath: string;
  private state: ToolchainStateFile | null = null;
  private versionCache = new Map<string, string | null>();
  private syncCache = new Map<ToolchainName, ResolvedToolchain>();
  private installJobs = new Map<ManagedTool, InstallProgress>();
  private installErrors = new Map<ManagedTool, string>();
  private cancelFlags = new Map<ManagedTool, boolean>();

  constructor(deps: ToolchainServiceDeps) {
    this.dataDir = deps.dataDir;
    // Snapshot: exporting resolved dirs into process.env must not feed back
    // into system detection.
    this.env = deps.env ?? { ...process.env };
    this.basePath = this.env[pathKey(this.env)] ?? "";
    this.exportTarget = deps.exportPathTo ?? null;
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.probeVersionImpl =
      deps.probeVersion ??
      (async (binaryPath) => {
        try {
          const proc = Bun.spawn([binaryPath, "--version"], { stdout: "pipe", stderr: "pipe" });
          const timer = setTimeout(() => proc.kill(), 5000);
          const exitCode = await proc.exited;
          clearTimeout(timer);
          if (exitCode !== 0) {
            return null;
          }
          const text = await new Response(proc.stdout).text();
          return text.trim().split(/\s+/).pop() || null;
        } catch {
          return null;
        }
      });
    this.now = deps.now ?? Date.now;
  }

  private async withState(): Promise<ToolchainStateFile> {
    if (!this.state) {
      this.state = await loadState(this.dataDir);
    }
    return this.state;
  }

  private async persist(state: ToolchainStateFile): Promise<void> {
    this.state = state;
    await saveState(this.dataDir, state);
  }

  private async probeVersion(binaryPath: string): Promise<string | null> {
    if (this.versionCache.has(binaryPath)) {
      return this.versionCache.get(binaryPath) ?? null;
    }
    const version = await this.probeVersionImpl(binaryPath);
    this.versionCache.set(binaryPath, version);
    return version;
  }

  private managedVersionDir(tool: ManagedTool): string {
    return path.join(this.dataDir, "toolchains", "tools", tool, pinFor(tool));
  }

  private managedToolPath(tool: ToolchainName): string | null {
    if (!(INSTALLABLE_TOOLCHAINS as ReadonlyArray<string>).includes(tool)) {
      return null;
    }
    const root = this.managedVersionDir(tool as ManagedTool);
    let candidate: string | null;
    switch (tool) {
      case "node":
        candidate = path.join(root, process.platform === "win32" ? "node.exe" : path.join("bin", "node"));
        break;
      case "uv":
        candidate = path.join(root, EXE("uv"));
        break;
      case "bun":
        candidate = path.join(root, EXE("bun"));
        break;
      case "git":
        // MinGit keeps the user-facing git in cmd/.
        candidate = path.join(root, "cmd", "git.exe");
        break;
      case "python":
        candidate = findManagedPython(root);
        break;
      default:
        candidate = null;
    }
    return candidate && existsSync(candidate) ? candidate : null;
  }

  /** A managed install exists for this tool on this platform. */
  isInstallable(tool: ToolchainName): tool is ManagedTool {
    if (tool === "python") {
      return true;
    }
    if (tool === "ripgrep") {
      return false;
    }
    return archiveFor(tool) !== null;
  }

  async resolve(tool: ToolchainName): Promise<ResolvedToolchain> {
    const state = await this.withState();
    const entry: ToolchainSourceEntry | undefined = state.sources[tool];

    let resolved: ResolvedToolchain;
    if (entry?.source === "custom") {
      const version = entry.path ? await this.probeVersion(entry.path).catch(() => null) : null;
      resolved = {
        source: "custom",
        explicit: true,
        path: entry.path ?? null,
        version: version ?? null,
        error: entry.path && !existsSync(entry.path) ? "Configured path does not exist" : null,
      };
    } else if (entry?.source === "unconfigured") {
      resolved = { source: "unconfigured", explicit: true, path: null, version: null, error: null };
    } else {
      resolved = await resolveDerivedToolchain(tool, {
        dataDir: this.dataDir,
        env: this.env,
        managedPath: this.managedToolPath(tool),
        probeVersion: (binaryPath) => this.probeVersion(binaryPath),
      });
    }

    this.syncCache.set(tool, resolved);
    this.exportPath();
    return resolved;
  }

  /** Warm the synchronous cache (call at daemon startup). */
  async warmup(): Promise<void> {
    for (const tool of TOOLCHAIN_NAMES) {
      await this.resolve(tool);
    }
  }

  private cached(tool: ToolchainName): ResolvedToolchain {
    return (
      this.syncCache.get(tool) ?? { source: "unconfigured", explicit: false, path: null, version: null, error: null }
    );
  }

  /** Prefix the export target's PATH with the resolved bin dirs. */
  private exportPath(): void {
    if (!this.exportTarget) {
      return;
    }
    // Only add dirs the original PATH lacks: moving an existing entry such as
    // /usr/bin to the front would reorder lookups for every other command.
    const normalize = (dir: string) => path.resolve(dir).toLowerCase();
    const existing = new Set(this.basePath.split(path.delimiter).filter(Boolean).map(normalize));
    const added = this.binDirsSync().filter((dir) => !existing.has(normalize(dir)));
    const key = pathKey(this.exportTarget);
    this.exportTarget[key] = [...added, this.basePath].filter(Boolean).join(path.delimiter);
  }

  async status(tool: ToolchainName): Promise<ToolchainStatus> {
    const managed = tool as ManagedTool;
    const install = this.installJobs.get(managed) ?? null;
    const installError = this.installErrors.get(managed) ?? null;
    const resolved = await this.resolve(tool);
    const installable = this.isInstallable(tool);
    return {
      tool,
      source: resolved.source,
      explicit: resolved.explicit,
      path: resolved.path,
      version: resolved.version,
      error: installError ?? resolved.error,
      pin: installable ? pinFor(managed) : null,
      install,
      installable,
    };
  }

  async list(): Promise<Array<ToolchainStatus>> {
    return Promise.all(TOOLCHAIN_NAMES.map((tool) => this.status(tool)));
  }

  async setSource(
    tool: ToolchainName,
    source: "custom" | "unconfigured",
    customPath?: string,
  ): Promise<ToolchainStatus> {
    const state = await this.withState();
    if (source === "custom") {
      if (!customPath || !existsSync(customPath)) {
        throw new Error(`Custom toolchain path does not exist: ${customPath}`);
      }
      state.sources[tool] = { source: "custom", explicit: true, path: customPath };
    } else {
      state.sources[tool] = { source: "unconfigured", explicit: true };
    }
    this.versionCache.clear();
    await this.persist(state);
    return this.status(tool);
  }

  async removeSource(tool: ToolchainName): Promise<ToolchainStatus> {
    const state = await this.withState();
    delete state.sources[tool];
    // Reverting a managed install removes its tree so bundled/system can
    // serve again; without this the derived managed source would simply
    // re-resolve and the UI revert would do nothing.
    const tree = path.join(this.dataDir, "toolchains", "tools", tool);
    try {
      fs.rmSync(tree, { recursive: true, force: true });
    } catch (error) {
      console.warn(`[toolchains] failed to remove managed tree for ${tool}:`, error);
    }
    this.versionCache.clear();
    await this.persist(state);
    return this.status(tool);
  }

  install(tool: ManagedTool): { started: boolean } {
    if (this.installJobs.has(tool) || !this.isInstallable(tool)) {
      return { started: false };
    }
    const progress: InstallProgress = { phase: "downloading", tool, version: pinFor(tool), startedAt: this.now() };
    this.installJobs.set(tool, progress);
    this.installErrors.delete(tool);
    this.cancelFlags.set(tool, false);
    void this.runInstall(tool);
    return { started: true };
  }

  private async runInstall(tool: ManagedTool): Promise<void> {
    const advance = (phase: InstallProgress["phase"]) => {
      const job = this.installJobs.get(tool);
      if (job) {
        this.installJobs.set(tool, { ...job, phase });
      }
    };
    const cancelled = () => this.cancelFlags.get(tool) === true;
    let succeeded = false;
    try {
      if (tool === "python") {
        const uv = await this.resolve("uv");
        await installPythonWithUv({ dataDir: this.dataDir, uvPath: uv.path, cancelled, onPhase: advance });
      } else {
        await installToolchain(tool, {
          dataDir: this.dataDir,
          fetchImpl: this.fetchImpl,
          cancelled,
          onPhase: (phase) => advance(phase),
          postExtract: tool === "bun" ? addBunxAlias : undefined,
        });
      }
      succeeded = true;
    } catch (error) {
      const job = this.installJobs.get(tool);
      if (job) {
        const message = error instanceof Error ? error.message : String(error);
        this.installJobs.set(tool, { ...job, phase: "idle" });
        // Surface the failure on the next status poll.
        this.installErrors.set(tool, message);
      }
    }
    if (succeeded) {
      // Activation changed the tree: refresh the version probe and the warm
      // sync cache so consumers immediately see the managed tool.
      this.versionCache.clear();
      await this.resolve(tool).catch(() => undefined);
    }
    // Keep the job record for one poll so the UI sees completion.
    setTimeout(() => {
      this.installJobs.delete(tool);
      this.installErrors.delete(tool);
      this.cancelFlags.delete(tool);
    }, 2500);
  }

  cancelInstall(tool: ManagedTool): void {
    this.cancelFlags.set(tool, true);
  }

  /**
   * Rewrite a spawn command through the resolved toolchains. Unresolvable
   * commands return unchanged so PATH lookup (and its error) still applies.
   */
  async resolveCommand(command: string, args: Array<string>): Promise<{ command: string; args: Array<string> }> {
    const tool = COMMAND_TOOL[command];
    if (tool) {
      await this.resolve(tool);
    }
    return this.resolveCommandSync(command, args);
  }

  /**
   * Synchronous variant backed by the warm cache. Serves sync host seams
   * (MCP `processCommandWithArgs`); callers should have run `warmup()` once
   * at startup — cache misses resolve to the input unchanged.
   */
  resolveCommandSync(command: string, args: Array<string>): { command: string; args: Array<string> } {
    const tool = COMMAND_TOOL[command];
    const resolved = tool ? this.cached(tool) : null;
    if (!tool || !resolved?.path) {
      return { command, args };
    }
    const binDir = binDirFor(resolved.path);
    switch (command) {
      case "npm":
      case "npx": {
        const cliRelative = process.platform === "win32" ? "node_modules/npm/bin" : "../lib/node_modules/npm/bin";
        const cli = path.join(binDir, cliRelative, command === "npx" ? "npx-cli.js" : "npm-cli.js");
        return existsSync(cli) ? { command: resolved.path, args: [cli, ...args] } : { command, args };
      }
      case "uvx": {
        const uvx = path.join(binDir, EXE("uvx"));
        // `uvx pkg` is `uv tool run pkg`; never pass uvx's arguments to bare `uv`.
        return existsSync(uvx) ? { command: uvx, args } : { command: resolved.path, args: ["tool", "run", ...args] };
      }
      case "bunx": {
        const bunx = path.join(binDir, EXE("bunx"));
        // `bunx pkg` is `bun x pkg`.
        return existsSync(bunx) ? { command: bunx, args } : { command: resolved.path, args: ["x", ...args] };
      }
      default:
        return { command: resolved.path, args };
    }
  }

  /** Bin dirs that should be prepended to PATH for spawned consumers. */
  async binDirs(): Promise<Array<string>> {
    for (const tool of TOOLCHAIN_NAMES) {
      await this.resolve(tool);
    }
    return this.binDirsSync();
  }

  /** Synchronous `binDirs` backed by the warm cache. */
  binDirsSync(): Array<string> {
    const dirs: Array<string> = [];
    for (const tool of TOOLCHAIN_NAMES) {
      const resolved = this.cached(tool);
      if (resolved.path) {
        dirs.push(binDirFor(resolved.path));
      }
    }
    return [...new Set(dirs)];
  }

  /** Synchronous bin dir of one tool, or null when unresolved. */
  binDirForToolSync(tool: ToolchainName): string | null {
    const resolved = this.cached(tool);
    return resolved.path ? binDirFor(resolved.path) : null;
  }
}

/**
 * Bun archives ship only `bun`; `bunx` is the same binary invoked by that
 * name. Add the alias next to it so agents that run `bunx` directly work:
 * a symlink on POSIX, a hard link (falling back to a copy) on Windows.
 */
async function addBunxAlias(stagedDir: string): Promise<void> {
  const bun = path.join(stagedDir, EXE("bun"));
  const bunx = path.join(stagedDir, EXE("bunx"));
  if (!existsSync(bun) || existsSync(bunx)) {
    return;
  }
  try {
    if (process.platform === "win32") {
      linkSync(bun, bunx);
    } else {
      symlinkSync("bun", bunx);
    }
  } catch {
    try {
      await Bun.write(bunx, Bun.file(bun));
      if (process.platform !== "win32") {
        chmodSync(bunx, 0o755);
      }
    } catch (error) {
      console.warn("[toolchains] could not add a bunx alias; `bunx` will run as `bun x`:", error);
    }
  }
}
