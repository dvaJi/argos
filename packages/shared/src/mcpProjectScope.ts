/**
 * Project-scoped MCP server arguments.
 *
 * A stdio server's args may contain `${projectDir}`. It is replaced by the
 * project the server works on:
 * - ACP agents start their MCP servers per session, so it is the session's
 *   project folder;
 * - Argos' own runtime runs one process for every session, so it is the
 *   server's configured working folder (`cwd`).
 *
 * When no folder is known the server must not start: a sandbox flag without
 * a root would silently fall back to whatever directory the host runs in.
 */

export const PROJECT_DIR_PLACEHOLDER = "${projectDir}";

export function usesProjectDir(args: ReadonlyArray<string> | undefined): boolean {
  return Boolean(args?.some((arg) => arg.includes(PROJECT_DIR_PLACEHOLDER)));
}

/** Substitute the placeholder, or return null when it is used but no folder is known. */
export function substituteProjectDir(
  args: ReadonlyArray<string>,
  projectDir: string | null | undefined,
): Array<string> | null {
  if (!usesProjectDir(args)) {
    return [...args];
  }
  const dir = projectDir?.trim();
  if (!dir) {
    return null;
  }
  return args.map((arg) => arg.replaceAll(PROJECT_DIR_PLACEHOLDER, dir));
}
