import { existsSync } from "node:fs";
import path from "node:path";

/**
 * The `tar` to spawn for archive work.
 *
 * On Windows this is always the system bsdtar (`%SystemRoot%\System32\tar.exe`,
 * shipped since Windows 10 1803). A GNU tar earlier on PATH (Git Bash, MSYS2,
 * Cygwin) treats `C:\…` as a remote `host:path` ("Cannot connect to C: resolve
 * failed") and cannot read zip archives at all, so plain `tar` breaks whenever
 * the daemon inherits such a PATH. Elsewhere `tar` from PATH is fine.
 */
export function systemTarCommand(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists = existsSync,
): string {
  if (platform !== "win32") {
    return "tar";
  }
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? String.raw`C:\Windows`;
  const systemTar = path.win32.join(systemRoot, "System32", "tar.exe");
  return exists(systemTar) ? systemTar : "tar";
}
