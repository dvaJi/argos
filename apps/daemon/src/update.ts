import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { resolveDaemonVersion } from "./version";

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

type ParsedVersion = { core: number[]; prerelease: string[] };

const parseVersion = (version: string): ParsedVersion | null => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(version.trim());
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split(".") : [],
  };
};

/**
 * Semver ordering (major.minor.patch, then prerelease < release). Returns null
 * when either side isn't a semver string, so callers never treat an
 * unparseable dev build as "older" and offer a downgrade.
 */
export function compareVersions(a: string, b: string): number | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  for (let i = 0; i < 3; i += 1) {
    if (left.core[i] !== right.core[i]) return left.core[i] - right.core[i];
  }
  if (left.prerelease.length === 0 || right.prerelease.length === 0) {
    return right.prerelease.length - left.prerelease.length;
  }
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < length; i += 1) {
    const l = left.prerelease[i];
    const r = right.prerelease[i];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    if (l === r) continue;
    const ln = /^\d+$/.test(l) ? Number(l) : null;
    const rn = /^\d+$/.test(r) ? Number(r) : null;
    if (ln !== null && rn !== null) return ln - rn;
    if (ln !== null) return -1;
    if (rn !== null) return 1;
    return l < r ? -1 : 1;
  }
  return 0;
}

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
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    const res = await fetch(`${API_BASE}/releases/latest`, { headers, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    if (!res.ok) return null;
    const data = (await res.json()) as ReleaseLatest;
    const tag = String(data.tag_name || "").replace(/^v/, "");
    if (!tag) return null;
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
export async function getCachedUpdateCheck(options: { force?: boolean } = {}): Promise<UpdateCheckResult | null> {
  if (!options.force && cachedCheck && Date.now() - cachedCheck.at < CHECK_CACHE_TTL_MS) {
    return cachedCheck.result;
  }
  const result = await checkForUpdate(undefined, process.env.GITHUB_TOKEN);
  if (result) cachedCheck = { at: Date.now(), result };
  return result;
}

/** Test hook. */
export function resetUpdateCheckCache(): void {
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
  if (env.ARGOS_DESKTOP_BOOTSTRAP) return "bundled";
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
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Download `asset` and verify it against its published `.sha256` sidecar. */
async function fetchVerified(baseUrl: string, asset: string): Promise<Buffer> {
  const buf = await fetchBuffer(`${baseUrl}/${asset}`);
  const shaRes = await fetch(`${baseUrl}/${asset}.sha256`);
  if (!shaRes.ok) throw new Error(`Could not verify checksum for ${asset}: no checksum (${shaRes.status})`);
  const expected = (await shaRes.text()).trim().split(/\s+/)[0]?.toLowerCase();
  const actual = createHash("sha256").update(buf).digest("hex");
  if (!expected || expected !== actual) {
    throw new Error(`Checksum mismatch for ${asset}.\n  expected: ${expected}\n  actual:   ${actual}`);
  }
  return buf;
}

/**
 * Replace the binary at `target` with the staged `tmp` file.
 * POSIX: renaming over a running binary is safe (old inode is kept).
 * Windows: a running .exe cannot be overwritten, but it can be renamed;
 * move the locked target aside to `<target>.old` first.
 */
function replaceBinary(tmpPath: string, target: string): void {
  if (process.platform !== "win32") {
    renameSync(tmpPath, target);
    return;
  }
  try {
    renameSync(tmpPath, target);
    return;
  } catch {
    // fall through to the rename-aside path
  }
  const oldPath = `${target}.old`;
  rmSync(oldPath, { force: true });
  try {
    renameSync(target, oldPath);
  } catch {
    throw new Error(`Cannot replace ${target}. Stop the daemon, then re-run \`argos-daemon update\`.`);
  }
  renameSync(tmpPath, target);
}

/**
 * Swap `<installDir>/web` for the release's web UI. Only runs when that
 * directory already exists (the installer layout), so source checkouts and
 * custom `--web-root` setups are left alone. Uses the system `tar`, like the
 * installer (present on Linux, macOS and Windows 10+).
 */
async function replaceWebAssets(baseUrl: string, installDir: string): Promise<boolean> {
  const webDir = join(installDir, "web");
  if (!existsSync(webDir)) return false;

  let archive: Buffer;
  try {
    archive = await fetchVerified(baseUrl, WEB_ASSET);
  } catch (error) {
    // Older releases don't publish the web UI; keep the current assets.
    if (error instanceof Error && error.message.startsWith("Download failed (404)")) return false;
    throw error;
  }

  const stagingRoot = mkdtempSync(join(installDir, ".web-update-"));
  try {
    const archivePath = join(stagingRoot, WEB_ASSET);
    const extractDir = join(stagingRoot, "web");
    await Bun.write(archivePath, archive);
    await Bun.write(join(extractDir, ".keep"), "");
    const tar = Bun.spawnSync(["tar", "-xzf", archivePath, "-C", extractDir]);
    if (tar.exitCode !== 0) {
      throw new Error(`Failed to extract ${WEB_ASSET}: ${tar.stderr.toString().trim()}`);
    }
    rmSync(join(extractDir, ".keep"), { force: true });
    if (!existsSync(join(extractDir, "index.html"))) throw new Error(`${WEB_ASSET} does not contain index.html.`);

    const previous = join(stagingRoot, "web.previous");
    renameSync(webDir, previous);
    try {
      renameSync(extractDir, webDir);
    } catch (error) {
      renameSync(previous, webDir);
      throw error;
    }
    return true;
  } finally {
    rmSync(stagingRoot, { recursive: true, force: true });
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
 * Check for a newer release and, if available, download + verify + atomically
 * replace the binary (and the installed web UI). Throws on any failure and
 * performs no restart; the caller decides how to restart.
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
    throw error;
  }

  const webUpdated = await replaceWebAssets(baseUrl, dir);
  return { updated: true, fromVersion: current, toVersion: check.latest, webUpdated, binaryPath: target };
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
    if (result.webUpdated) console.log("Web UI updated.");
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
export const RESTART_EXIT_CODE = 75;

/** Shut down gracefully so the supervisor starts the updated binary. */
export function requestRestart(delayMs = 750): boolean {
  if (!restartHandler) return false;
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
  if (applyInFlight) return applyInFlight;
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
