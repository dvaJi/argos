import { systemTarCommand } from "@argos/backend-core/runtime/systemTar";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, linkSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { compareVersions } from "@argos/shared/semver";
import { resolveDaemonVersion } from "./version";

export { compareVersions };

const REPO = "dvaJi/argos";
const API_BASE = `https://api.github.com/repos/${REPO}`;
const RELEASE_BASE = `https://github.com/${REPO}/releases/download`;
const CHECK_TIMEOUT_MS = 6000;
/** GitHub allows 60 unauthenticated API requests per hour; reuse a check for a while. */
const CHECK_CACHE_TTL_MS = 30 * 60 * 1000;
const WEB_ASSET = "argos-web.tar.gz";

export type UpdateCheckResult = {
  current: string;
  latest: string;
  hasUpdate: boolean;
  htmlUrl: string;
};

type ReleaseLatest = { tag_name?: string; html_url?: string; prerelease?: boolean };

const isNewer = (latest: string, current: string) => (compareVersions(latest, current) ?? 0) > 0;

/**
 * Resolve the latest non-prerelease release tag.
 * Returns null on any network/API error so callers can stay silent.
 */
export async function checkForUpdate(currentVersion?: string, token?: string): Promise<UpdateCheckResult | null> {
  const current = currentVersion ?? resolveDaemonVersion();
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "argos-daemon",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  try {
    const res = await fetch(`${API_BASE}/releases/latest`, { headers, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as ReleaseLatest;
    const tag = String(data.tag_name || "").replace(/^v/, "");
    if (!tag) {
      return null;
    }
    return {
      current,
      latest: tag,
      hasUpdate: isNewer(tag, current),
      htmlUrl: String(data.html_url || `https://github.com/${REPO}/releases`),
    };
  } catch {
    return null;
  }
}

let cachedCheck: { at: number; result: UpdateCheckResult } | null = null;

/** `checkForUpdate` with a short-lived cache; failed checks are never cached. */
async function getCachedUpdateCheck(options: { force?: boolean } = {}): Promise<UpdateCheckResult | null> {
  if (!options.force && cachedCheck && Date.now() - cachedCheck.at < CHECK_CACHE_TTL_MS) {
    return cachedCheck.result;
  }
  const result = await checkForUpdate(undefined, process.env.GITHUB_TOKEN);
  if (result) {
    cachedCheck = { at: Date.now(), result };
  }
  return result;
}

/** Test hook. */
function resetUpdateCheckCache(): void {
  cachedCheck = null;
}

/**
 * How this daemon was installed:
 * - `bundled`: spawned by the desktop app from its resources; it updates with the app.
 * - `standalone`: the compiled `argos-daemon` binary (install.sh / install.ps1); can self-update.
 * - `source`: running from source under Bun (dev); never self-updates.
 */
export type DaemonInstallKind = "bundled" | "standalone" | "source";

export function detectInstallKind(
  env: NodeJS.ProcessEnv = process.env,
  execPath = process.execPath,
): DaemonInstallKind {
  if (env.ARGOS_DESKTOP_BOOTSTRAP) {
    return "bundled";
  }
  return basename(execPath).startsWith("argos-daemon") ? "standalone" : "source";
}

/**
 * True when a service manager will start the daemon again after it exits:
 * systemd sets INVOCATION_ID for every service; other supervisors can opt in
 * with ARGOS_DAEMON_SUPERVISED=1.
 */
export function isSupervised(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.INVOCATION_ID) || env.ARGOS_DAEMON_SUPERVISED === "1";
}

/** Map the current process to a release asset + installed binary name. */
export function detectAsset(): { asset: string; binary: string } {
  const os = process.platform === "win32" ? "windows" : process.platform; // darwin | linux | windows
  const arch = process.arch; // x64 | arm64
  const ext = process.platform === "win32" ? ".exe" : "";
  return {
    asset: `argos-daemon-${os}-${arch}${ext}`,
    binary: `argos-daemon${ext}`,
  };
}

async function fetchBuffer(url: string): Promise<Buffer> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Download failed (${res.status}): ${url}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

/** Download `asset` and verify it against its published `.sha256` sidecar. */
async function fetchVerified(baseUrl: string, asset: string): Promise<Buffer> {
  const buf = await fetchBuffer(`${baseUrl}/${asset}`);
  const shaRes = await fetch(`${baseUrl}/${asset}.sha256`);
  if (!shaRes.ok) {
    throw new Error(`Could not verify checksum for ${asset}: no checksum (${shaRes.status})`);
  }
  const expected = (await shaRes.text()).trim().split(/\s+/)[0]?.toLowerCase();
  const actual = createHash("sha256").update(buf).digest("hex");
  if (!expected || expected !== actual) {
    throw new Error(`Checksum mismatch for ${asset}.\n  expected: ${expected}\n  actual:   ${actual}`);
  }
  return buf;
}

/**
 * Keep a copy of the binary that is about to be replaced at `backupPath`, so
 * a later step that fails can put it back. Best effort: without a copy there
 * is simply no rollback. A hard link is free; a copy covers filesystems
 * without them.
 */
function keepPreviousBinary(target: string, backupPath: string): void {
  try {
    rmSync(backupPath, { force: true });
  } catch {
    // Left over from an update the daemon was not restarted after (Windows).
    return;
  }
  if (!existsSync(target)) {
    return;
  }
  try {
    linkSync(target, backupPath);
    return;
  } catch {
    // no hard links on this filesystem; fall through to a copy
  }
  try {
    copyFileSync(target, backupPath);
  } catch {
    // nothing to roll back to
  }
}

/**
 * Replace the binary at `target` with the staged `tmp` file. The previous
 * binary is kept at `<target>.old` for `restoreBinary`.
 * POSIX: renaming over a running binary is safe (old inode is kept).
 * Windows: a running .exe cannot be overwritten, but it can be renamed;
 * move the locked target aside to `<target>.old` first.
 */
function replaceBinary(tmpPath: string, target: string): void {
  const oldPath = `${target}.old`;
  if (process.platform === "win32") {
    try {
      // Only kept when the rename below succeeds; otherwise the running
      // binary is moved aside to the same path.
      keepPreviousBinary(target, oldPath);
      renameSync(tmpPath, target);
      return;
    } catch {
      // fall through to the rename-aside path
    }
    rmSync(oldPath, { force: true });
    try {
      renameSync(target, oldPath);
    } catch {
      throw new Error(`Cannot replace ${target}. Stop the daemon, then re-run \`argos-daemon update\`.`);
    }
    renameSync(tmpPath, target);
    return;
  }
  keepPreviousBinary(target, oldPath);
  renameSync(tmpPath, target);
}

/** Put the binary kept by `replaceBinary` back (a later step failed). */
function restoreBinary(target: string): void {
  const oldPath = `${target}.old`;
  if (!existsSync(oldPath)) {
    return;
  }
  rmSync(target, { force: true });
  renameSync(oldPath, target);
}

function discardPreviousBinary(target: string): void {
  try {
    rmSync(`${target}.old`, { force: true });
  } catch {
    // Still the running binary on Windows until the daemon restarts; the next
    // update removes it.
  }
}

type StagedWebAssets = {
  stagingRoot: string;
  /** The extracted tree, ready to become `<installDir>/web`. */
  extractDir: string;
};

/**
 * Download, verify and extract the release's web UI into a staging directory
 * next to `<installDir>/web`, without touching the installed one. Only runs
 * when that directory already exists (the installer layout), so source
 * checkouts and custom `--web-root` setups are left alone. Uses the system
 * `tar`, like the installer (present on Linux, macOS and Windows 10+).
 *
 * Returns null when there is nothing to install: no `web` directory, or an
 * older release that does not publish the web UI. Throws when the download,
 * checksum or extraction fails, before anything on disk has been replaced.
 */
async function stageWebAssets(baseUrl: string, installDir: string): Promise<StagedWebAssets | null> {
  const webDir = join(installDir, "web");
  if (!existsSync(webDir)) {
    return null;
  }

  let archive: Buffer;
  try {
    archive = await fetchVerified(baseUrl, WEB_ASSET);
  } catch (error) {
    // Older releases don't publish the web UI; keep the current assets.
    if (error instanceof Error && error.message.startsWith("Download failed (404)")) {
      return null;
    }
    throw error;
  }

  const stagingRoot = mkdtempSync(join(installDir, ".web-update-"));
  try {
    const archivePath = join(stagingRoot, WEB_ASSET);
    const extractDir = join(stagingRoot, "web");
    await Bun.write(archivePath, archive);
    await Bun.write(join(extractDir, ".keep"), "");
    const tar = Bun.spawnSync([systemTarCommand(), "-xzf", archivePath, "-C", extractDir]);
    if (tar.exitCode !== 0) {
      throw new Error(`Failed to extract ${WEB_ASSET}: ${tar.stderr.toString().trim()}`);
    }
    rmSync(join(extractDir, ".keep"), { force: true });
    if (!existsSync(join(extractDir, "index.html"))) {
      throw new Error(`${WEB_ASSET} does not contain index.html.`);
    }
    return { stagingRoot, extractDir };
  } catch (error) {
    rmSync(stagingRoot, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Swap `<installDir>/web` for the staged copy, putting the installed one back
 * if that fails. The old tree is left inside `stagingRoot` for the caller to
 * remove.
 */
function installStagedWebAssets(staged: StagedWebAssets, installDir: string): void {
  const webDir = join(installDir, "web");
  const previous = join(staged.stagingRoot, "web.previous");
  renameSync(webDir, previous);
  try {
    renameSync(staged.extractDir, webDir);
  } catch (error) {
    renameSync(previous, webDir);
    throw error;
  }
}

export type SelfUpdateOptions = {
  installDir?: string;
  token?: string;
};

export type SelfUpdateResult = {
  updated: boolean;
  fromVersion: string;
  toVersion: string;
  /** Whether `<installDir>/web` was replaced too. */
  webUpdated: boolean;
  binaryPath: string;
};

/**
 * Check for a newer release and, if available, download + verify + install
 * the binary (and the installed web UI). Both downloads are staged before
 * anything is replaced, and the previous binary is restored if the web UI
 * cannot be installed, so a failed update leaves the install on one version.
 * Throws on any failure and performs no restart; the caller decides how to
 * restart.
 */
export async function applySelfUpdate(opts: SelfUpdateOptions = {}): Promise<SelfUpdateResult> {
  const current = resolveDaemonVersion();
  const check = await checkForUpdate(current, opts.token);
  if (!check) {
    throw new Error("Could not determine the latest release (network error or rate limited). Try again later.");
  }

  const { asset, binary } = detectAsset();
  const target = opts.installDir ? join(opts.installDir, binary) : process.execPath;
  const dir = opts.installDir ?? dirname(target);
  if (!check.hasUpdate) {
    return { updated: false, fromVersion: current, toVersion: current, webUpdated: false, binaryPath: target };
  }

  const baseUrl = `${RELEASE_BASE}/v${check.latest}`;
  let buf: Buffer;
  try {
    buf = await fetchVerified(baseUrl, asset);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      message.startsWith("Download failed")
        ? `${message}\nAsset missing for this platform? See ${check.htmlUrl}`
        : message,
    );
  }

  // Stage the web UI before touching the binary: a download, checksum or
  // extraction failure here leaves the install exactly as it was.
  const stagedWeb = await stageWebAssets(baseUrl, dir);

  const tmpPath = join(dir, `.${binary}.update.${process.pid}.tmp`);
  await Bun.write(tmpPath, buf);
  try {
    chmodSync(tmpPath, 0o755);
  } catch {
    // chmod may fail on some filesystems; the rename target usually inherits acceptable bits
  }

  try {
    replaceBinary(tmpPath, target);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    if (stagedWeb) {
      rmSync(stagedWeb.stagingRoot, { recursive: true, force: true });
    }
    throw error;
  }

  // The binary is the new one from here on. If the web UI cannot be swapped
  // in, put the previous binary back so both stay on the same version — a
  // later attempt would otherwise see nothing left to update and never
  // repair the web UI.
  try {
    if (stagedWeb) {
      installStagedWebAssets(stagedWeb, dir);
    }
  } catch (error) {
    restoreBinary(target);
    throw error;
  } finally {
    if (stagedWeb) {
      rmSync(stagedWeb.stagingRoot, { recursive: true, force: true });
    }
  }
  discardPreviousBinary(target);

  return {
    updated: true,
    fromVersion: current,
    toVersion: check.latest,
    webUpdated: stagedWeb !== null,
    binaryPath: target,
  };
}

/** CLI entry for `argos-daemon update`: prints progress and exits 1 on failure. */
export async function runSelfUpdate(opts: SelfUpdateOptions = {}): Promise<void> {
  try {
    const result = await applySelfUpdate(opts);
    if (!result.updated) {
      console.log(`Already up to date (v${result.fromVersion}).`);
      return;
    }
    console.log(`Updated v${result.fromVersion} -> v${result.toVersion} at ${result.binaryPath}.`);
    if (result.webUpdated) {
      console.log("Web UI updated.");
    }
    console.log("Restart the daemon to apply. Under systemd:");
    console.log("  systemctl --user restart argos-daemon   (or: sudo systemctl restart argos-daemon)");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

let restartHandler: ((exitCode: number) => void) | null = null;

/** Registered by the daemon entry once graceful shutdown is wired up. */
export function registerRestartHandler(handler: (exitCode: number) => void): void {
  restartHandler = handler;
}

/**
 * Exit code that makes systemd restart the service under both
 * `Restart=always` and `Restart=on-failure` (EX_TEMPFAIL).
 */
const RESTART_EXIT_CODE = 75;

/** Shut down gracefully so the supervisor starts the updated binary. */
export function requestRestart(delayMs = 750): boolean {
  if (!restartHandler) {
    return false;
  }
  const handler = restartHandler;
  // Let the route response reach the client before the socket closes.
  setTimeout(() => handler(RESTART_EXIT_CODE), delayMs);
  return true;
}

export type DaemonUpdateStatusSnapshot = {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  installKind: DaemonInstallKind;
  canSelfUpdate: boolean;
  supervised: boolean;
  releaseUrl: string | null;
};

/** Status for `daemon.getUpdateStatus`. */
export async function getDaemonUpdateStatus(options: { force?: boolean } = {}): Promise<DaemonUpdateStatusSnapshot> {
  const currentVersion = resolveDaemonVersion();
  const installKind = detectInstallKind();
  const check = await getCachedUpdateCheck(options);
  return {
    currentVersion,
    latestVersion: check?.latest ?? null,
    hasUpdate: Boolean(check && isNewer(check.latest, currentVersion)),
    installKind,
    canSelfUpdate: installKind === "standalone",
    supervised: isSupervised(),
    releaseUrl: check?.htmlUrl ?? null,
  };
}

export type DaemonApplyUpdateResult = {
  updated: boolean;
  fromVersion: string;
  toVersion: string;
  webUpdated: boolean;
  restarting: boolean;
  restartHint: string | null;
};

let applyInFlight: Promise<DaemonApplyUpdateResult> | null = null;

/**
 * `daemon.applyUpdate`: self-update a standalone install, then restart through
 * the supervisor when there is one. Concurrent calls share one run.
 */
export function applyDaemonUpdate(
  deps: { applySelfUpdate?: typeof applySelfUpdate; requestRestart?: typeof requestRestart } = {},
): Promise<DaemonApplyUpdateResult> {
  if (applyInFlight) {
    return applyInFlight;
  }
  const run = async (): Promise<DaemonApplyUpdateResult> => {
    const installKind = detectInstallKind();
    if (installKind !== "standalone") {
      throw new Error(
        installKind === "bundled"
          ? "This daemon is bundled with the desktop app; update the app instead."
          : "This daemon runs from source; pull and rebuild instead.",
      );
    }
    const result = await (deps.applySelfUpdate ?? applySelfUpdate)({ token: process.env.GITHUB_TOKEN });
    resetUpdateCheckCache();
    if (!result.updated) {
      return { ...result, restarting: false, restartHint: null };
    }
    const restarting = isSupervised() && (deps.requestRestart ?? requestRestart)();
    return {
      updated: true,
      fromVersion: result.fromVersion,
      toVersion: result.toVersion,
      webUpdated: result.webUpdated,
      restarting,
      restartHint: restarting
        ? null
        : "Restart the daemon to finish updating (e.g. systemctl --user restart argos-daemon).",
    };
  };
  applyInFlight = run().finally(() => {
    applyInFlight = null;
  });
  return applyInFlight;
}
