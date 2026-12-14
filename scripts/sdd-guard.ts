import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const args = process.argv.slice(2);
const baseIndex = args.indexOf("--base");
const baseRef = baseIndex >= 0 ? args[baseIndex + 1] : null;

/** Files that are documentation or repository metadata, not implementation. */
const EXEMPT_PATTERNS = [
  /^docs\//,
  /^\.agents\//,
  /^\.claude\//,
  /^\.github\/(?:ISSUE_TEMPLATE|PULL_REQUEST_TEMPLATE|CODEOWNERS)/,
  /^(?:AGENTS|CLAUDE|README|CONTRIBUTING|LICENSE|NOTICE)(?:\.md)?$/i,
  /^\.gitignore$/,
];
const SDD_FILE_PATTERN = /^docs\/(?:features|issues|architecture)\/([^/]+)\/(spec|plan|tasks)\.md$/;
const RELEASE_PATTERNS = [
  /^package\.json$/,
  /^apps\/[^/]+\/package\.json$/,
  /^CHANGELOG\.md$/,
  /^scripts\/release-/,
  /^scripts\/sync-release-version\.ts$/,
  /^scripts\/bump-tap\.ts$/,
  /^distro\//,
];

function git(argv: string[]): string {
  return execFileSync("git", argv, { cwd: ROOT, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
}

function refExists(ref: string): boolean {
  try {
    git(["rev-parse", "--verify", "--quiet", ref]);
    return true;
  } catch {
    return false;
  }
}

/**
 * PR checks pass the base explicitly. Local runs use the branch's upstream
 * base so committed specs count; on a PR merge commit the first parent is it.
 */
function resolveBase(): string | null {
  if (baseRef) return baseRef;
  if (process.env.SDD_BASE?.trim()) return process.env.SDD_BASE.trim();
  for (const ref of ["origin/master", "origin/main", "master", "main"]) {
    if (refExists(ref)) return ref;
  }
  try {
    const parents = git(["rev-list", "--parents", "-n", "1", "HEAD"]).trim().split(/\s+/);
    if (parents.length > 2) return "HEAD^1";
  } catch {
    // No usable base; fall back to the working tree.
  }
  return null;
}

function normalize(file: string): string {
  return (file.includes(" -> ") ? file.split(" -> ").pop() : file).split(path.sep).join("/");
}

function workingTreeFiles(): string[] {
  const status = git(["status", "--porcelain", "-uall"])
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.slice(3).trim())
    .map(normalize);
  const tracked = git(["diff", "--name-only", "HEAD"]).split(/\r?\n/).filter(Boolean).map(normalize);
  return [...status, ...tracked];
}

function changedFiles(base: string | null): string[] {
  const committed = base
    ? git(["diff", "--name-only", `${base}...HEAD`])
        .split(/\r?\n/)
        .filter(Boolean)
        .map(normalize)
    : [];
  return [...new Set([...committed, ...workingTreeFiles()])];
}

async function exists(relative: string): Promise<boolean> {
  try {
    await fs.stat(path.join(ROOT, relative));
    return true;
  } catch {
    return false;
  }
}

function isNonReleaseChange(file: string): boolean {
  return (
    !EXEMPT_PATTERNS.some((pattern) => pattern.test(file)) &&
    !RELEASE_PATTERNS.some((pattern) => pattern.test(file))
  );
}

const base = resolveBase();
const changed = changedFiles(base);
const nonReleaseChanges = changed.filter(isNonReleaseChange);

if (nonReleaseChanges.length === 0) {
  console.log("SDD guard passed: no non-release changes.");
  process.exit(0);
}

const sddFolders = new Set<string>();
for (const file of changed) {
  const match = file.match(SDD_FILE_PATTERN);
  if (match) sddFolders.add(`docs/${file.split("/")[1]}/${match[1]}`);
}

const completeFolders = [];
for (const folder of sddFolders) {
  const required = ["spec.md", "plan.md", "tasks.md"];
  const checks = await Promise.all(required.map((file) => exists(`${folder}/${file}`)));
  if (checks.every(Boolean)) completeFolders.push(folder);
}

if (completeFolders.length > 0) {
  console.log(
    `SDD guard passed: ${completeFolders.length} complete SDD folder(s) for ${nonReleaseChanges.length} non-release change(s).`,
  );
  process.exit(0);
}

console.error(
  `SDD guard failed: ${nonReleaseChanges.length} non-release file(s) changed without a complete SDD folder.`,
);
for (const file of nonReleaseChanges.slice(0, 12)) console.error(`- ${file}`);
if (!base) {
  console.error("Could not detect a branch base; pass --base <ref> or set SDD_BASE.");
}
console.error(
  "Create docs/features/<goal>/, docs/issues/<goal>/, or docs/architecture/<goal>/ with spec.md, plan.md, and tasks.md. Release metadata is exempt.",
);
process.exit(1);
