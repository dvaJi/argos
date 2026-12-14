import { realpath } from "node:fs/promises";
import path from "node:path";
import {
  resolveReadPathAsync,
  resolveToCwd,
} from "../../node_modules/@earendil-works/pi-coding-agent/dist/core/tools/path-utils.js";
import { isPathWithin } from "../../node_modules/@earendil-works/pi-coding-agent/dist/utils/paths.js";

const OUTSIDE = "This run can only read files inside its project folder.";

/** The part of a loaded Pi skill needed to let a run read it. */
interface LoadedSkill {
  filePath: string;
  baseDir: string;
}

/**
 * What the agent's own skills add to the readable paths. A skill is the folder
 * of its SKILL.md; any other file is only itself, because its folder may hold
 * unrelated files.
 */
export function skillReadRoots(skills: Array<LoadedSkill>): Array<string> {
  return skills.map((skill) => (path.basename(skill.filePath) === "SKILL.md" ? skill.baseDir : skill.filePath));
}

/**
 * Why a restricted run may not make this read-tool call, or undefined when it may.
 *
 * Outside text steers these runs, so a read outside the project could put a
 * credential into the answer. Pi's resolver decides which path the tool opens
 * (`~`, `@`, `file://`, Unicode variants), and the real path is what counts, so
 * a link inside the project cannot lead out of it.
 */
export async function restrictedReadBlock(
  toolName: string,
  input: unknown,
  cwd: string,
  extraRoots: Array<string>,
): Promise<string | undefined> {
  const requested = input && typeof input === "object" ? (input as { path?: unknown }).path : undefined;
  if (requested !== undefined && typeof requested !== "string") {
    return OUTSIDE;
  }
  try {
    const target =
      toolName === "read" ? await resolveReadPathAsync(requested ?? "", cwd) : resolveToCwd(requested || ".", cwd);
    const real = await realOrMissing(target);
    for (const root of [cwd, ...extraRoots]) {
      // A missing file has no real path: compare it as written, so the tool can report it.
      const allowed = real === null ? isPathWithin(root, target) : isPathWithin(await realpath(root), real);
      if (allowed) {
        return undefined;
      }
    }
  } catch {
    // A path that cannot be checked is not read.
  }
  return OUTSIDE;
}

async function realOrMissing(target: string): Promise<string | null> {
  try {
    return await realpath(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}
