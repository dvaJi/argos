import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { archiveFor, pinFor } from "./catalog";
import type { ArchiveToolchain } from "./catalog";
import type { ToolchainArchive } from "./types";

/**
 * Managed install pipeline: fetch -> verify sha256 -> extract to staging ->
 * atomic rename to tools/<tool>/<pin>. The previous tree is rotated to
 * `.prev` (never deleted while it may still be running — Windows locks it
 * with EBUSY/EPERM). A failed or cancelled install leaves the previous tree
 * active. Cancel is a cooperative flag checked between phases.
 */

export class ToolchainInstallError extends Error {
  readonly code: string;
  constructor(message: string, code = "install_failed") {
    super(message);
    this.name = "ToolchainInstallError";
    this.code = code;
  }
}

export interface InstallContext {
  dataDir: string;
  fetchImpl: typeof fetch;
  /** Cooperative cancel flag, checked between phases. */
  cancelled: () => boolean;
  /** Injectable extractor (defaults to `tar -xf`). */
  extract?: (archivePath: string, destinationDir: string) => Promise<void>;
  /** Injectable archive (tests); defaults to the catalog pin. */
  archive?: ToolchainArchive;
  /** Phase progress callback (activating fires just before the rename). */
  onPhase?: (phase: "downloading" | "extracting" | "activating") => void;
  /** Runs on the extracted staging tree before activation (e.g. add a `bunx` link). */
  postExtract?: (stagedDir: string) => Promise<void> | void;
}

function ensureCancel(ctx: { cancelled: () => boolean }, phase: string): void {
  if (ctx.cancelled()) {
    throw new ToolchainInstallError(`Install cancelled during ${phase}`, "cancelled");
  }
}

function classifyFsError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException)?.code ?? "";
  if (code === "EPERM" || code === "EBUSY") {
    return "disk";
  }
  return "install_failed";
}

/**
 * The archive extractor. On Windows always use the system bsdtar: a GNU tar
 * earlier on PATH (Git Bash, MSYS2) reads `C:\…` as a remote `host:path`
 * and cannot unpack zips at all.
 */
export function tarCommand(env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform !== "win32") {
    return "tar";
  }
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? String.raw`C:\Windows`;
  const systemTar = path.join(systemRoot, "System32", "tar.exe");
  return existsSync(systemTar) ? systemTar : "tar";
}

async function defaultExtract(archivePath: string, destinationDir: string): Promise<void> {
  if (process.platform !== "win32" && archivePath.toLowerCase().endsWith(".zip")) {
    const zip = unzipSync(await Bun.file(archivePath).bytes());
    for (const [entry, content] of Object.entries(zip)) {
      const output = path.resolve(destinationDir, entry.replaceAll("\\", "/"));
      const relative = path.relative(destinationDir, output);
      if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || !relative) {
        throw new ToolchainInstallError("Invalid ZIP entry path");
      }
      if (entry.endsWith("/")) {
        mkdirSync(output, { recursive: true });
      } else {
        mkdirSync(path.dirname(output), { recursive: true });
        await Bun.write(output, content);
        if (path.basename(output) === "bun") {
          chmodSync(output, 0o755);
        }
      }
    }
    return;
  }
  const proc = Bun.spawn([tarCommand(), "-xf", archivePath, "-C", destinationDir], {
    stdout: "ignore",
    stderr: "pipe",
  });
  const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  if (exitCode !== 0) {
    throw new ToolchainInstallError(`Archive extraction failed (tar exit ${exitCode}): ${stderr.slice(0, 400)}`);
  }
}

/** Extract, then collapse a single top-level directory into `destinationDir`. */
async function extractAndFlatten(
  archivePath: string,
  destinationDir: string,
  extract: (archivePath: string, destinationDir: string) => Promise<void>,
): Promise<void> {
  const staging = `${destinationDir}.staging-${Date.now()}`;
  mkdirSync(staging, { recursive: true });
  try {
    await extract(archivePath, staging);
    const topLevel = readdirSync(staging).filter((entry) => !entry.startsWith("."));
    if (topLevel.length === 1 && statSync(path.join(staging, topLevel[0]!)).isDirectory()) {
      // node-v24.18.0-win-x64/... or uv-x86_64-pc-windows-msvc/...
      renameSync(path.join(staging, topLevel[0]!), destinationDir);
    } else {
      renameSync(staging, destinationDir);
    }
  } finally {
    // Remove the staging dir when the tree moved out of it; keep it (with its
    // partial contents) when extraction failed so the archive can be inspected.
    try {
      if (readdirSync(staging).length === 0) {
        rmSync(staging, { recursive: true, force: true });
      }
    } catch {
      // best-effort
    }
  }
}

export async function installToolchain(tool: ArchiveToolchain, ctx: InstallContext): Promise<void> {
  const archive = ctx.archive ?? archiveFor(tool);
  if (!archive) {
    throw new ToolchainInstallError(`No managed archive is catalogued for ${tool} on this platform`, "no_archive");
  }
  const pin = pinFor(tool);
  const baseDir = path.join(ctx.dataDir, "toolchains");
  const toolsDir = path.join(baseDir, "tools", tool);
  const versionDir = path.join(toolsDir, pin);
  const downloadsDir = path.join(baseDir, "downloads");

  mkdirSync(downloadsDir, { recursive: true });
  mkdirSync(toolsDir, { recursive: true });
  ensureCancel(ctx, "download");
  ctx.onPhase?.("downloading");

  // Download + verify while streaming: hash and persist chunks as they
  // arrive instead of buffering the whole archive in memory.
  const archivePath = path.join(downloadsDir, archive.filename);
  let response: Response;
  try {
    response = await ctx.fetchImpl(archive.url);
  } catch (error) {
    throw new ToolchainInstallError(
      `Download failed: ${error instanceof Error ? error.message : String(error)}`,
      "network",
    );
  }
  if (!response.ok) {
    // Release the error body so the underlying connection returns to the pool.
    try {
      await response.body?.cancel();
    } catch {
      // best-effort
    }
    throw new ToolchainInstallError(`Download failed: HTTP ${response.status} for ${archive.url}`, "network");
  }
  ensureCancel(ctx, "download");
  const digest = createHash("sha256");
  const writer = Bun.file(archivePath).writer();
  try {
    for await (const chunk of unsafeCoerce<AsyncIterable<Uint8Array>>(response.body)) {
      digest.update(chunk);
      writer.write(chunk);
      ensureCancel(ctx, "download");
    }
  } finally {
    await writer.end();
  }
  ensureCancel(ctx, "download");
  const checksum = digest.digest("hex");
  if (checksum !== archive.sha256) {
    rmSync(archivePath, { force: true });
    throw new ToolchainInstallError(
      `Checksum mismatch for ${archive.filename}: expected ${archive.sha256}, got ${checksum}`,
      "checksum_mismatch",
    );
  }
  ensureCancel(ctx, "extract");
  ctx.onPhase?.("extracting");

  // Stage the new tree outside the active path.
  const stagingTarget = `${versionDir}.incoming`;
  if (existsSync(stagingTarget)) {
    renameSync(stagingTarget, `${stagingTarget}.old-${Date.now()}`);
  }
  try {
    await extractAndFlatten(archivePath, stagingTarget, ctx.extract ?? defaultExtract);
    await ctx.postExtract?.(stagingTarget);
    ensureCancel(ctx, "activating");
  } catch (error) {
    // A cancelled or failed extract must not leak a partial staging tree.
    try {
      rmSync(stagingTarget, { recursive: true, force: true });
    } catch {
      // best-effort
    }
    if (error instanceof ToolchainInstallError && error.code === "cancelled") {
      throw error;
    }
    throw new ToolchainInstallError(
      error instanceof Error ? error.message : String(error),
      error instanceof ToolchainInstallError ? error.code : classifyFsError(error),
    );
  }

  ctx.onPhase?.("activating");
  activateStagedTree(stagingTarget, versionDir);
  // Archive the partial download no longer needed.
  try {
    rmSync(archivePath, { force: true });
  } catch {
    // best-effort
  }
}

/**
 * Activate atomically: rotate the previous tree to `.prev`, then rename the
 * staged tree into place. Rolls the previous tree back if the rename fails.
 */
function activateStagedTree(stagingTarget: string, versionDir: string): void {
  if (existsSync(versionDir)) {
    const prevPath = `${versionDir}.prev`;
    if (existsSync(prevPath)) {
      try {
        rmSync(prevPath, { recursive: true, force: true });
      } catch {
        // Windows keeps the old tree busy; archive it instead of deleting.
        try {
          renameSync(prevPath, `${prevPath}-${Date.now()}`);
        } catch {
          // Leave it; the rename below will fail with a clear error if truly locked.
        }
      }
    }
    renameSync(versionDir, prevPath);
  }
  try {
    renameSync(stagingTarget, versionDir);
  } catch (error) {
    // Roll the previous tree back so the active install is never missing.
    const prevPath = `${versionDir}.prev`;
    if (existsSync(prevPath)) {
      renameSync(prevPath, versionDir);
    }
    throw new ToolchainInstallError(
      `Activation failed: ${error instanceof Error ? error.message : String(error)}`,
      classifyFsError(error),
    );
  }
}

export interface PythonInstallContext {
  dataDir: string;
  /** Resolved uv binary; Python is installed through it. */
  uvPath: string | null;
  cancelled: () => boolean;
  onPhase?: (phase: "downloading" | "extracting" | "activating") => void;
  /** Injectable uv runner (tests). Resolves to the exit code and stderr. */
  runUv?: (uvPath: string, args: Array<string>, cancelled: () => boolean) => Promise<{ code: number; stderr: string }>;
}

async function defaultRunUv(
  uvPath: string,
  args: Array<string>,
  cancelled: () => boolean,
): Promise<{ code: number; stderr: string }> {
  const proc = Bun.spawn([uvPath, ...args], { stdout: "pipe", stderr: "pipe" });
  const poll = setInterval(() => {
    if (cancelled()) {
      proc.kill();
    }
  }, 250);
  try {
    const code = await proc.exited;
    return { code, stderr: await new Response(proc.stderr).text() };
  } finally {
    clearInterval(poll);
  }
}

/**
 * Install the pinned Python through uv (`uv python install`), which downloads
 * a python-build-standalone build and verifies its hash. The install lands in
 * a staging dir first and is activated with the same atomic rename as the
 * archive installs.
 */
export async function installPythonWithUv(ctx: PythonInstallContext): Promise<void> {
  if (!ctx.uvPath) {
    throw new ToolchainInstallError("Python is installed through uv. Install or configure uv first.", "missing_uv");
  }
  const pin = pinFor("python");
  const toolsDir = path.join(ctx.dataDir, "toolchains", "tools", "python");
  const versionDir = path.join(toolsDir, pin);
  const stagingTarget = `${versionDir}.incoming`;
  mkdirSync(toolsDir, { recursive: true });
  if (existsSync(stagingTarget)) {
    rmSync(stagingTarget, { recursive: true, force: true });
  }
  ensureCancel(ctx, "download");
  ctx.onPhase?.("downloading");
  const run = ctx.runUv ?? defaultRunUv;
  const { code, stderr } = await run(
    ctx.uvPath,
    ["python", "install", pin, "--install-dir", stagingTarget, "--no-bin"],
    ctx.cancelled,
  );
  if (ctx.cancelled()) {
    rmSync(stagingTarget, { recursive: true, force: true });
    throw new ToolchainInstallError("Install cancelled during download", "cancelled");
  }
  if (code !== 0) {
    rmSync(stagingTarget, { recursive: true, force: true });
    throw new ToolchainInstallError(`uv python install failed (exit ${code}): ${stderr.trim().slice(-400)}`);
  }
  ctx.onPhase?.("activating");
  activateStagedTree(stagingTarget, versionDir);
}

/**
 * The interpreter inside a uv-managed Python tree: the full-version
 * `cpython-<x.y.z>-…` dir (uv also adds a minor-version link, which a rename
 * of the tree breaks, so links are skipped).
 */
export function findManagedPython(versionDir: string): string | null {
  let entries: Array<string>;
  try {
    entries = readdirSync(versionDir);
  } catch {
    return null;
  }
  const installs = entries
    .filter((entry) => /^(cpython|pypy)-\d+\.\d+\.\d+/i.test(entry))
    .toSorted()
    .toReversed();
  for (const entry of installs) {
    const root = path.join(versionDir, entry);
    const candidate = process.platform === "win32" ? path.join(root, "python.exe") : path.join(root, "bin", "python3");
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}
