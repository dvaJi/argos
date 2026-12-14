import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();

const GENERIC_SKILLS = new Set([
  "awwwards-animations",
  "baseline-ui",
  "design-taste-frontend",
  "shadcn",
  "tanstack-form",
  "tanstack-pacer",
  "tanstack-query",
  "tanstack-ranger",
  "tanstack-router",
  "tanstack-store",
  "tanstack-table",
  "tanstack-virtual",
  "vercel-composition-patterns",
  "vercel-react-best-practices",
  "vgpu",
  "vite",
  "web-design-guidelines",
]);

const REPO_SKILLS = new Set([
  "argos-data-import",
  "argos-release",
  "argos-sdd",
  "argos-storybook",
  "bun-file-io",
  "fork-sync",
  "infs-image",
  "mcp-acp-update",
  "pi-update",
  "react-doctor",
]);

const ROOT_NAMES = new Set([
  "AGENTS.md",
  "CLAUDE.md",
  "CONTRIBUTING.md",
  "README.md",
  "copilot-instructions.md",
  ".cursorrules",
  ".windsurfrules",
  ".clinerules",
]);

const EXCLUDED_PREFIXES = ["node_modules/", "dist/", "out/", "build/", "runtime/", "apps/desktop/test-results/"];

type InventoryRow = { path: string; bytes: number; extension: string; group: string; class: string };

function trackedFiles(): string[] {
  const output = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" });
  return output.split("\u0000").filter(Boolean);
}

function skillName(relativePath: string): string | null {
  const match = relativePath.match(/(?:^|\/)\.(?:agents|commandcode)\/skills\/([^/]+)\//);
  return match ? match[1] : null;
}

function groupFor(relativePath: string): string {
  if (ROOT_NAMES.has(relativePath)) return "root-instruction";
  if (relativePath.startsWith(".agents/skills/") || relativePath.startsWith(".commandcode/skills/")) return "skill";
  if (relativePath.startsWith("apps/mobile/.agents/skills/")) return "mobile-skill";
  if (relativePath.startsWith("docs/archives/")) return "docs-archive";
  if (relativePath.startsWith("docs/features/") || relativePath.startsWith("docs/issues/")) return "docs-sdd";
  if (relativePath.startsWith("docs/")) return "docs-reference";
  return "human-doc";
}

function classFor(relativePath: string, group: string): string {
  if (group === "root-instruction") return "instruction";
  if (group === "skill") {
    const name = skillName(relativePath);
    if (name && GENERIC_SKILLS.has(name)) return "generic-public-reference";
    if (name && REPO_SKILLS.has(name)) return "repo-specific-procedure";
    return "skill-other";
  }
  if (group === "mobile-skill") return "domain-skill";
  if (group === "docs-archive") return "stale-archive";
  if (group === "docs-sdd") return "sdd-record";
  if (group === "docs-reference") return "current-reference";
  return "human-doc";
}

function isTextCandidate(relativePath: string): boolean {
  if (EXCLUDED_PREFIXES.some((prefix) => relativePath.startsWith(prefix))) return false;
  if (ROOT_NAMES.has(relativePath)) return true;
  if (!relativePath.endsWith(".md") && !relativePath.endsWith(".mdc") && !relativePath.endsWith(".txt")) return false;
  return (
    relativePath.startsWith("docs/") ||
    relativePath.startsWith(".agents/") ||
    relativePath.startsWith(".commandcode/") ||
    relativePath.startsWith("apps/mobile/.agents/") ||
    relativePath.startsWith("apps/mobile/AGENTS.md") ||
    relativePath.startsWith("distro/")
  );
}

const rows: InventoryRow[] = [];
for (const relativePath of trackedFiles()) {
  if (!isTextCandidate(relativePath)) continue;
  const stats = fs.statSync(path.join(ROOT, relativePath), { throwIfNoEntry: false });
  if (!stats?.isFile()) continue;
  const group = groupFor(relativePath);
  rows.push({
    path: relativePath,
    bytes: stats.size,
    extension: path.extname(relativePath) || path.basename(relativePath),
    group,
    class: classFor(relativePath, group),
  });
}

rows.sort((a, b) => a.path.localeCompare(b.path));

const outputPath = process.argv[2];
const header = "path,bytes,extension,group,class";
const csv = [header, ...rows.map((row) => `${row.path},${row.bytes},${row.extension},${row.group},${row.class}`)].join("\n");
if (outputPath) {
  await Bun.write(path.resolve(ROOT, outputPath), `${csv}\n`);
}

const summary = new Map<string, { files: number; bytes: number }>();
for (const row of rows) {
  const key = `${row.group}/${row.class}`;
  const current = summary.get(key) ?? { files: 0, bytes: 0 };
  current.files += 1;
  current.bytes += row.bytes;
  summary.set(key, current);
}

console.log(`Agent-facing text inventory: ${rows.length} files, ${rows.reduce((total, row) => total + row.bytes, 0)} bytes.`);
for (const [key, value] of [...summary.entries()].sort()) {
  console.log(`${String(value.files).padStart(5)} files ${String(value.bytes).padStart(9)} bytes  ${key}`);
}
if (outputPath) console.log(`CSV written to ${outputPath}`);
