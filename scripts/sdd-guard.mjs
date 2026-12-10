import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const args = process.argv.slice(2);
const baseIndex = args.indexOf("--base");
const baseRef = baseIndex >= 0 ? args[baseIndex + 1] : null;

const SOURCE_PATTERN = /^(?:apps|packages|scripts)\/.*\.(?:ts|tsx|mts|cts|js|mjs)$/;
const SDD_FILE_PATTERN = /^docs\/(?:features|issues|architecture)\/([^/]+)\/(spec|plan|tasks)\.md$/;
const RELEASE_PATTERNS = [
  /^package\.json$/,
  /^CHANGELOG\.md$/,
  /^scripts\/release-/,
  /^scripts\/sync-release-version\.mjs$/,
  /^scripts\/bump-tap\.mjs$/,
  /^distro\//,
];

function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
}

function changedFiles() {
  if (baseRef) {
    return git(["diff", "--name-only", `${baseRef}...HEAD`]).split(/\r?\n/).filter(Boolean);
  }
  const status = git(["status", "--porcelain", "-uall"])
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.slice(3).trim())
    .map((file) => (file.includes(" -> ") ? file.split(" -> ").pop() : file));
  const tracked = git(["diff", "--name-only", "HEAD"]).split(/\r?\n/).filter(Boolean);
  return [...new Set([...status, ...tracked].map((file) => file.split(path.sep).join("/")))];
}

async function exists(relative) {
  try {
    await fs.stat(path.join(ROOT, relative));
    return true;
  } catch {
    return false;
  }
}

const changed = changedFiles();
const sourceChanges = changed.filter((file) => SOURCE_PATTERN.test(file));
const nonReleaseSource = sourceChanges.filter((file) => !RELEASE_PATTERNS.some((pattern) => pattern.test(file)));

if (nonReleaseSource.length === 0) {
  console.log("SDD guard passed: no non-release source changes.");
  process.exit(0);
}

const sddFolders = new Set();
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
  console.log(`SDD guard passed: ${completeFolders.length} complete SDD folder(s) for ${nonReleaseSource.length} source change(s).`);
  process.exit(0);
}

console.error(
  `SDD guard failed: ${nonReleaseSource.length} source file(s) changed without a complete SDD folder.`,
);
for (const file of nonReleaseSource.slice(0, 12)) console.error(`- ${file}`);
console.error(
  "Create docs/features/<goal>/, docs/issues/<goal>/, or docs/architecture/<goal>/ with spec.md, plan.md, and tasks.md. Release metadata is exempt.",
);
process.exit(1);
