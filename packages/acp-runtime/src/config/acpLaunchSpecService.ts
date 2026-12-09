import { systemTarCommand } from "@argos/backend-core/runtime/systemTar";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { unzipSync } from "fflate";
import logger from "@argos/shared/logger";
import type {
  AcpAgentConfig,
  AcpAgentInstallState,
  AcpManualAgent,
  AcpRegistryAgent,
  AcpRegistryBinaryDistribution,
  AcpResolvedLaunchSpec,
} from "@argos/shared/presenter";

type RegistryDistributionSelection =
  | {
      type: "binary";
      targetKey: string;
      binary: AcpRegistryBinaryDistribution;
    }
  | {
      type: "npx" | "uvx";
      runner: {
        package: string;
        args?: Array<string>;
        env?: Record<string, string>;
      };
    };

const SAFE_INSTALL_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/;

const sanitizeRelativePath = (input: string): string => {
  const trimmed = input.replace(/^\.\/+/, "").trim();
  const normalized = path.posix.normalize(trimmed.replaceAll("\\", "/"));
  if (!normalized || normalized.startsWith("..") || path.posix.isAbsolute(normalized)) {
    throw new Error(`Unsafe archive path: ${input}`);
  }
  return normalized;
};

const sanitizeInstallSegment = (value: string, label: string): string => {
  const trimmed = value.trim();
  if (!trimmed || !SAFE_INSTALL_SEGMENT_PATTERN.test(trimmed)) {
    throw new Error(`Unsafe ACP registry ${label}: ${value}`);
  }
  return trimmed;
};

const ensureDir = (dir: string): void => {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
};

const isPathWithinRoot = (candidatePath: string, rootPath: string, allowEqual = false): boolean => {
  const relative = path.relative(rootPath, candidatePath);
  if (!relative) {
    return allowEqual;
  }

  return !relative.startsWith("..") && !path.isAbsolute(relative);
};

const listFilesRecursive = (root: string): Array<string> => {
  if (!fs.existsSync(root)) {
    return [];
  }

  const entries = fs.readdirSync(root, { withFileTypes: true });
  const files: Array<string> = [];
  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFilesRecursive(fullPath));
      continue;
    }
    files.push(fullPath);
  }
  return files;
};

export class AcpLaunchSpecService {
  private readonly installRoot: string;

  constructor(registryRoot: string) {
    this.installRoot = path.join(registryRoot, "agents");
    ensureDir(this.installRoot);
  }

  buildRegistryPreview(agent: AcpRegistryAgent): Pick<AcpAgentConfig, "command" | "args"> {
    const selection = this.selectRegistryDistribution(agent);
    if (!selection) {
      return {
        command: "unsupported",
        args: [],
      };
    }

    if (selection.type === "binary") {
      return {
        command: selection.binary.cmd,
        args: selection.binary.args ?? [],
      };
    }

    return {
      command: selection.type,
      args:
        selection.type === "npx"
          ? ["-y", selection.runner.package, ...(selection.runner.args ?? [])]
          : [selection.runner.package, ...(selection.runner.args ?? [])],
    };
  }

  selectRegistryDistribution(agent: AcpRegistryAgent): RegistryDistributionSelection | null {
    const platformKey = this.getPlatformKey();

    if (platformKey && agent.distribution.binary?.[platformKey]) {
      return {
        type: "binary",
        targetKey: platformKey,
        binary: agent.distribution.binary[platformKey],
      };
    }

    if (agent.distribution.npx) {
      return {
        type: "npx",
        runner: agent.distribution.npx,
      };
    }

    if (agent.distribution.uvx) {
      return {
        type: "uvx",
        runner: agent.distribution.uvx,
      };
    }

    return null;
  }

  async ensureRegistryAgentInstalled(
    agent: AcpRegistryAgent,
    currentState: AcpAgentInstallState | null,
    options?: { repair?: boolean },
  ): Promise<AcpAgentInstallState> {
    const selection = this.selectRegistryDistribution(agent);
    const lastCheckedAt = Date.now();

    if (!selection) {
      logger.warn(
        `[ACP Install] No compatible distribution for ${agent.id} v${agent.version} on ${process.platform}/${process.arch}`,
      );
      return {
        status: "error",
        version: agent.version,
        distributionType: null,
        lastCheckedAt,
        error: `No compatible distribution found for ${process.platform}/${process.arch}`,
      };
    }

    if (selection.type !== "binary") {
      logger.debug(
        `[ACP Install] ${agent.id} uses ${selection.type} runner (${selection.runner.package}) — no local install needed (target v${agent.version})`,
      );
      return {
        status: "installed",
        distributionType: selection.type,
        version: agent.version,
        lastCheckedAt,
        installedAt: currentState?.installedAt ?? lastCheckedAt,
        installDir: null,
        error: null,
      };
    }

    const binaryConfig = selection.binary;
    const installDir = this.getBinaryInstallDir(agent);
    const commandPath = this.resolveInstalledBinaryPath(installDir, binaryConfig.cmd);

    if (!options?.repair && commandPath) {
      logger.debug(`[ACP Install] ${agent.id} v${agent.version} already installed at ${installDir}`);
      this.sweepStaleInstallDirs(agent.id);
      return {
        status: "installed",
        distributionType: "binary",
        version: agent.version,
        lastCheckedAt,
        installedAt: currentState?.installedAt ?? lastCheckedAt,
        installDir,
        error: null,
      };
    }

    let swappedDir: string | null = null;

    try {
      logger.info(
        `[ACP Install] Installing ${agent.id} v${agent.version} → ${installDir}${options?.repair ? " (repair)" : ""}`,
      );
      if (options?.repair && fs.existsSync(installDir)) {
        swappedDir = this.replaceInstallDir(installDir);
      }
      ensureDir(installDir);

      const downloadPath = await this.downloadArchive(binaryConfig.archive, agent);
      if (binaryConfig.format === "executable") {
        this.installStandaloneExecutable(downloadPath, installDir, binaryConfig.cmd);
      } else {
        await this.extractArchive(downloadPath, installDir);
      }
      fs.rmSync(downloadPath, { force: true });

      const installedCommand = this.resolveInstalledBinaryPath(installDir, binaryConfig.cmd);
      if (!installedCommand) {
        throw new Error(`Installed archive does not contain ${binaryConfig.cmd}`);
      }

      if (process.platform !== "win32") {
        fs.chmodSync(installedCommand, 0o755);
      }

      this.sweepStaleInstallDirs(agent.id);

      logger.info(`[ACP Install] Installed ${agent.id} v${agent.version} at ${installDir}`);
      return {
        status: "installed",
        distributionType: "binary",
        version: agent.version,
        lastCheckedAt,
        installedAt: lastCheckedAt,
        installDir,
        error: null,
      };
    } catch (error) {
      logger.warn(
        `[ACP Install] Failed to install ${agent.id} v${agent.version}:`,
        error instanceof Error ? error.message : String(error),
      );
      if (swappedDir) {
        this.restoreSwappedInstallDir(swappedDir, installDir);
      }
      return {
        status: "error",
        distributionType: "binary",
        version: agent.version,
        lastCheckedAt,
        installedAt: currentState?.installedAt ?? null,
        installDir,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async uninstallRegistryAgent(agent: AcpRegistryAgent, installState: AcpAgentInstallState | null): Promise<void> {
    const selection = this.selectRegistryDistribution(agent);
    if (selection?.type !== "binary") {
      logger.debug(
        `[ACP Install] Skip uninstall for ${agent.id} (distribution ${selection?.type ?? "none"} has no local dir)`,
      );
      return;
    }
    logger.info(`[ACP Install] Uninstalling ${agent.id} v${agent.version}`);

    const candidateDirs = new Set<string>();
    if (typeof installState?.installDir === "string" && installState.installDir.trim()) {
      candidateDirs.add(path.resolve(installState.installDir));
    }
    candidateDirs.add(this.getBinaryInstallDir(agent));

    for (const installDir of candidateDirs) {
      this.removeInstallDir(installDir);
    }

    this.sweepStaleInstallDirs(agent.id);
    this.pruneEmptyAgentInstallRoot(agent.id);
  }

  async resolveRegistryLaunchSpec(
    agent: AcpRegistryAgent,
    installState: AcpAgentInstallState | null,
  ): Promise<AcpResolvedLaunchSpec> {
    const selection = this.selectRegistryDistribution(agent);
    if (!selection) {
      throw new Error(`ACP registry agent ${agent.id} does not support ${process.platform}/${process.arch}`);
    }

    if (selection.type === "binary") {
      const ensuredState = await this.ensureRegistryAgentInstalled(agent, installState);
      if (ensuredState.status !== "installed" || !ensuredState.installDir) {
        throw new Error(ensuredState.error || `Failed to install ACP agent ${agent.id}`);
      }

      const installedCommand = this.resolveInstalledBinaryPath(ensuredState.installDir, selection.binary.cmd);
      if (!installedCommand) {
        throw new Error(`Installed binary for ${agent.id} is missing`);
      }

      return {
        agentId: agent.id,
        source: "registry",
        distributionType: "binary",
        version: agent.version,
        command: installedCommand,
        args: selection.binary.args ?? [],
        env: selection.binary.env ?? {},
        installDir: ensuredState.installDir,
      };
    }

    return {
      agentId: agent.id,
      source: "registry",
      distributionType: selection.type,
      version: agent.version,
      command: selection.type,
      args:
        selection.type === "npx"
          ? ["-y", selection.runner.package, ...(selection.runner.args ?? [])]
          : [selection.runner.package, ...(selection.runner.args ?? [])],
      env: selection.runner.env ?? {},
      installDir: null,
    };
  }

  resolveManualLaunchSpec(agent: AcpManualAgent): AcpResolvedLaunchSpec {
    let command = agent.command;
    let args = agent.args ?? [];

    if (args.length === 0 && command.includes(" ")) {
      const tokens = command.split(/\s+/).filter(Boolean);
      command = tokens[0];
      args = tokens.slice(1);
    }

    return {
      agentId: agent.id,
      source: "manual",
      distributionType: "manual",
      command,
      args,
      env: agent.env ?? {},
      installDir: null,
    };
  }

  private getBinaryInstallDir(agent: AcpRegistryAgent): string {
    const safeAgentId = sanitizeInstallSegment(agent.id, "agent id");
    const safeVersion = sanitizeInstallSegment(agent.version, "agent version");
    const installDir = path.join(this.installRoot, safeAgentId, safeVersion);
    const resolvedInstallDir = path.resolve(installDir);
    const resolvedInstallRoot = path.resolve(this.installRoot);

    if (!isPathWithinRoot(resolvedInstallDir, resolvedInstallRoot)) {
      throw new Error(`Unsafe ACP install directory for ${agent.id}@${agent.version}`);
    }

    return resolvedInstallDir;
  }

  private resolveInstalledBinaryPath(installDir: string, cmd: string): string | null {
    const normalized = sanitizeRelativePath(cmd);
    const directPath = path.join(installDir, normalized);
    // A standalone download is saved as `<cmd>.exe` on Windows when the
    // registry's cmd has no extension.
    const directCandidates =
      process.platform === "win32" && !path.extname(directPath) ? [directPath, `${directPath}.exe`] : [directPath];
    const direct = directCandidates.find((candidate) => fs.existsSync(candidate));
    if (direct) {
      return direct;
    }

    const basename = path.basename(normalized);
    return listFilesRecursive(installDir).find((file) => path.basename(file) === basename) ?? null;
  }

  /**
   * A `format: "executable"` download is the program itself, not an archive
   * (Muse Code serves bare binaries). Save it under the configured command's
   * file name, which is what `resolveInstalledBinaryPath` looks for.
   */
  private installStandaloneExecutable(downloadPath: string, installDir: string, cmd: string): string {
    let fileName = path.basename(sanitizeRelativePath(cmd));
    if (process.platform === "win32" && !path.extname(fileName)) {
      fileName += ".exe";
    }
    ensureDir(installDir);
    const targetPath = path.join(installDir, fileName);
    fs.copyFileSync(downloadPath, targetPath);
    return targetPath;
  }

  private removeInstallDir(installDir: string): void {
    const resolvedInstallDir = path.resolve(installDir);
    const resolvedInstallRoot = path.resolve(this.installRoot);

    if (!isPathWithinRoot(resolvedInstallDir, resolvedInstallRoot)) {
      throw new Error(`Unsafe ACP install directory for uninstall: ${installDir}`);
    }

    if (!fs.existsSync(resolvedInstallDir)) {
      return;
    }

    fs.rmSync(resolvedInstallDir, { recursive: true, force: true });
    logger.info(`[ACP Install] Removed install dir ${resolvedInstallDir}`);
  }

  /**
   * Replaces an existing install dir ahead of a reinstall. On Windows a running
   * binary locks its version directory (rm fails with EACCES/EPERM/EBUSY), but
   * the directory itself can still be renamed while the process keeps its file
   * handle. Swap it aside and let `sweepStaleInstallDirs` remove it once the
   * process exits. Returns the swapped-aside path when a rename was used, or
   * null when the directory was deleted outright.
   */
  private replaceInstallDir(installDir: string): string | null {
    try {
      this.removeInstallDir(installDir);
      return null;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (process.platform !== "win32" || (code !== "EACCES" && code !== "EPERM" && code !== "EBUSY")) {
        throw error;
      }

      const swappedDir = `${installDir}.old-${Date.now()}`;
      fs.renameSync(installDir, swappedDir);
      logger.info(`[ACP Install] Install dir locked, swapped aside ${installDir} → ${swappedDir}`);
      return swappedDir;
    }
  }

  /** Restores a swapped-aside install dir after a fresh install failed. */
  private restoreSwappedInstallDir(swappedDir: string, installDir: string): void {
    try {
      fs.rmSync(installDir, { recursive: true, force: true });
    } catch {
      // The partial install dir may itself be locked; leave it for the sweep.
    }

    try {
      if (!fs.existsSync(installDir)) {
        fs.renameSync(swappedDir, installDir);
        logger.info(`[ACP Install] Restored swapped dir ${swappedDir} → ${installDir} after failed install`);
      }
    } catch {
      // Best effort; a later sweep removes the stale dir.
    }
  }

  /** Removes `.old-*` install dirs left behind by locked-file swap installs. */
  private sweepStaleInstallDirs(agentId: string): void {
    const safeAgentId = sanitizeInstallSegment(agentId, "agent id");
    const agentRoot = path.resolve(path.join(this.installRoot, safeAgentId));
    if (!isPathWithinRoot(agentRoot, path.resolve(this.installRoot))) {
      return;
    }

    let entries: Array<string>;
    try {
      entries = fs.readdirSync(agentRoot);
    } catch {
      return;
    }

    if (!Array.isArray(entries)) {
      return;
    }

    for (const entry of entries) {
      if (!entry.includes(".old-")) {
        continue;
      }

      try {
        const stalePath = path.join(agentRoot, entry);
        fs.rmSync(stalePath, { recursive: true, force: true });
        logger.debug(`[ACP Install] Swept stale install dir ${stalePath}`);
      } catch {
        // Still locked by a running process; retried on the next sweep.
      }
    }
  }

  private pruneEmptyAgentInstallRoot(agentId: string): void {
    const safeAgentId = sanitizeInstallSegment(agentId, "agent id");
    const agentRoot = path.resolve(path.join(this.installRoot, safeAgentId));
    const resolvedInstallRoot = path.resolve(this.installRoot);

    if (!isPathWithinRoot(agentRoot, resolvedInstallRoot) || !fs.existsSync(agentRoot)) {
      return;
    }

    const remainingEntries = fs.readdirSync(agentRoot);
    if (remainingEntries.length === 0) {
      fs.rmSync(agentRoot, { recursive: true, force: true });
    }
  }

  private getPlatformKey(): string | null {
    const platformMap: Record<string, string> = {
      darwin: "darwin",
      linux: "linux",
      win32: "windows",
    };
    const archMap: Record<string, string> = {
      arm64: "aarch64",
      x64: "x86_64",
    };

    const platform = platformMap[process.platform];
    const arch = archMap[process.arch];

    if (!platform || !arch) {
      return null;
    }

    return `${platform}-${arch}`;
  }

  private async downloadArchive(url: string, agent: AcpRegistryAgent): Promise<string> {
    const safeAgentId = sanitizeInstallSegment(agent.id, "agent id");
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `argos-acp-${safeAgentId}-`));
    const archivePath = path.join(tempDir, path.basename(new URL(url).pathname));
    const response = await fetch(url);
    if (!response.ok) {
      // Release the error body so the underlying connection returns to the pool.
      try {
        await response.body?.cancel();
      } catch {
        // best-effort
      }
      throw new Error(`Failed to download archive: ${response.status} ${response.statusText}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    fs.writeFileSync(archivePath, Buffer.from(arrayBuffer));
    return archivePath;
  }

  private async extractArchive(archivePath: string, targetDir: string): Promise<void> {
    const lowerName = archivePath.toLowerCase();

    if (lowerName.endsWith(".zip")) {
      const archive = unzipSync(new Uint8Array(fs.readFileSync(archivePath)));
      Object.entries(archive).forEach(([entryPath, content]) => {
        const normalized = sanitizeRelativePath(entryPath);
        const outputPath = path.join(targetDir, normalized);
        if (entryPath.endsWith("/")) {
          ensureDir(outputPath);
          return;
        }
        ensureDir(path.dirname(outputPath));
        fs.writeFileSync(outputPath, Buffer.from(content));
      });
      return;
    }

    this.validateTarEntries(archivePath);
    execFileSync(systemTarCommand(), ["-xf", archivePath, "-C", targetDir], {
      stdio: "ignore",
    });
  }

  private validateTarEntries(archivePath: string): void {
    const listed = execFileSync(systemTarCommand(), ["-tf", archivePath], {
      encoding: "utf8",
    });
    const verboseListed = execFileSync(systemTarCommand(), ["-tvf", archivePath], {
      encoding: "utf8",
    });

    const entries = listed.split(/\r?\n/).filter((entry) => entry.trim().length > 0);
    const verboseEntries = verboseListed.split(/\r?\n/).filter((entry) => entry.trim().length > 0);

    if (entries.length !== verboseEntries.length) {
      throw new Error("Failed to validate tar archive entries");
    }

    entries.forEach((entry, index) => {
      const type = verboseEntries[index]?.[0];
      if (type !== "-" && type !== "d") {
        throw new Error(`Unsupported tar entry type for ${entry}`);
      }
      sanitizeRelativePath(entry);
    });
  }
}
