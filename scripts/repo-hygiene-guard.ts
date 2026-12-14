import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const AGENTS_MAX_BYTES = 4096;
const FOREIGN_LOCKFILES = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock"]);

const violations: string[] = [];

function trackedFiles(): string[] {
  const output = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" });
  return output.split("\u0000").filter(Boolean);
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

function checkTrackedFiles(files: string[]): void {
  for (const file of files) {
    const base = path.basename(file);
    if (FOREIGN_LOCKFILES.has(base)) {
      violations.push(`[foreign-lockfile] ${file}: only bun.lock may be tracked.`);
    }
    if (/^(.*\/)?\.env(\.|$)/.test(file) && !/\.env\.(example|template|sample)$/.test(file)) {
      violations.push(`[tracked-env] ${file}: environment files must not be tracked.`);
    }
  }
}

async function checkArchives(): Promise<void> {
  const archives = path.join(ROOT, "docs/archives");
  if (await pathExists(archives)) {
    violations.push("[sdd-archives] docs/archives exists: delete completed SDD folders instead of archiving them.");
  }
}

async function checkAgentsBudget(): Promise<void> {
  const agents = path.join(ROOT, "AGENTS.md");
  if (!(await pathExists(agents))) {
    violations.push("[agents-missing] AGENTS.md is missing.");
    return;
  }
  const { size } = await fs.stat(agents);
  if (size > AGENTS_MAX_BYTES) {
    violations.push(
      `[agents-budget] AGENTS.md is ${size} bytes; the budget is ${AGENTS_MAX_BYTES}. Move enforceable rules into guards/tests.`,
    );
  }
}

async function skillNames(root: string): Promise<string[]> {
  const names: string[] = [];
  if (!(await pathExists(root))) return names;
  const entries = await fs.readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillFile = path.join(root, entry.name, "SKILL.md");
    if (!(await pathExists(skillFile))) continue;
    const source = await Bun.file(skillFile).text();
    const match = source.match(/^name:\s*(.+)$/m);
    names.push(match ? match[1].trim() : entry.name);
  }
  return names;
}

async function checkDuplicateSkills(): Promise<void> {
  const names = [
    ...(await skillNames(path.join(ROOT, ".agents/skills"))),
    ...(await skillNames(path.join(ROOT, ".commandcode/skills"))),
  ];
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) {
      violations.push(`[duplicate-skill] ${name}: the same skill name is exposed from more than one discovery directory.`);
    }
    seen.add(name);
  }
}

const files = trackedFiles();
checkTrackedFiles(files);
await checkArchives();
await checkAgentsBudget();
await checkDuplicateSkills();

if (violations.length > 0) {
  console.error(`Repo hygiene guard failed: ${violations.length} violation(s).`);
  for (const violation of violations) console.error(`- ${violation}`);
  process.exit(1);
}

console.log(`Repo hygiene guard passed: ${files.length} tracked files, no archives, no tracked env files, no duplicate skills.`);
