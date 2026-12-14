#!/usr/bin/env bun
/**
 * Storybook coverage report for @argos/ui.
 *
 *   bun run --filter @argos/ui storybook:coverage
 *   bun scripts/storybook-coverage.ts --days 60 --limit 15
 *
 * STALE: components with stories whose source changed in commits made after
 *   the stories/fixtures last changed (fixtures may no longer cover new props,
 *   states or layout).
 * CANDIDATES: components without stories, ranked by how many files import
 *   them (reuse) and how often they changed recently (churn).
 *
 * Read-only: it only runs git and reads files.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    days: { type: "string", default: "90" },
    limit: { type: "string", default: "20" },
  },
});
const days = Number(values.days);
const limit = Number(values.limit);
const uiRoot = path.resolve(import.meta.dirname, "..");
const componentsDir = path.join(uiRoot, "src", "components");

const git = (...args: string[]) => execFileSync("git", args, { cwd: uiRoot, encoding: "utf8" }).trim();
const rel = (file: string) => path.relative(uiRoot, file).replaceAll("\\", "/");

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });

const allSource = walk(path.join(uiRoot, "src")).filter((file) => /\.(tsx?|mts)$/.test(file));
const isComponentFile = (file: string) =>
  file.startsWith(componentsDir) &&
  file.endsWith(".tsx") &&
  !/\.(stories|fixtures|test|spec)\.tsx$/.test(file) &&
  /^[A-Z]/.test(path.basename(file));
const components = allSource.filter(isComponentFile);

const lastCommitTime = (files: string[]) => {
  const existing = files.filter((file) => existsSync(file)).map(rel);
  if (existing.length === 0) {
    return 0;
  }
  const out = git("log", "-1", "--format=%ct", "--", ...existing);
  return out ? Number(out) : 0;
};
const commitsSince = (file: string, sinceEpoch: number) =>
  git("log", `--since=${sinceEpoch + 1}`, "--format=%h %s", "--", rel(file))
    .split("\n")
    .filter(Boolean);
const churn = (file: string) =>
  git("log", `--since=${days}.days`, "--format=%h", "--", rel(file))
    .split("\n")
    .filter(Boolean).length;

// Importers: files whose import specifiers end with this component's path.
const sourceText = new Map<string, string>();
for (const file of allSource) {
  sourceText.set(file, await Bun.file(file).text());
}
const importerCount = (file: string) => {
  const stem = rel(file)
    .replace(/^src\//, "")
    .replace(/\.tsx$/, "");
  const name = path.basename(stem);
  const pattern = new RegExp(`from\\s+["'][^"']*(?:${stem.replaceAll("/", "\\/")}|\\/${name})["']`);
  let count = 0;
  for (const [other, text] of sourceText) {
    if (other !== file && !/\.(stories|fixtures)\.tsx?$/.test(other) && pattern.test(text)) {
      count += 1;
    }
  }
  return count;
};

const stale: { file: string; changes: string[] }[] = [];
const candidates: { file: string; importers: number; churn: number }[] = [];
for (const file of components) {
  const base = file.replace(/\.tsx$/, "");
  const storyFiles = [`${base}.stories.tsx`, `${base}.fixtures.ts`, `${base}.fixtures.tsx`];
  if (existsSync(storyFiles[0])) {
    const storiesTime = lastCommitTime(storyFiles);
    // Uncommitted stories count as "now" so in-progress work isn't flagged.
    const changes = storiesTime === 0 ? [] : commitsSince(file, storiesTime);
    if (changes.length > 0) {
      stale.push({ file: rel(file), changes });
    }
    continue;
  }
  candidates.push({ file: rel(file), importers: importerCount(file), churn: churn(file) });
}

console.log(`Components with stories: ${components.length - candidates.length}/${components.length}\n`);

console.log("STALE (component changed after its stories/fixtures):");
if (stale.length === 0) {
  console.log("  none");
}
for (const entry of stale) {
  console.log(`  ${entry.file}  (${entry.changes.length} commit(s))`);
  for (const change of entry.changes.slice(0, 5)) {
    console.log(`    - ${change}`);
  }
}

console.log(`\nCANDIDATES (no stories; importers = reuse, churn = commits in last ${days}d):`);
candidates
  .filter((entry) => entry.importers > 0 || entry.churn > 0)
  .toSorted((a, b) => b.importers * 2 + b.churn - (a.importers * 2 + a.churn))
  .slice(0, limit)
  .forEach((entry) => {
    console.log(
      `  ${String(entry.importers).padStart(3)} importers  ${String(entry.churn).padStart(3)} churn  ${entry.file}`,
    );
  });
