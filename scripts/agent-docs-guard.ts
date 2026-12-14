import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();

const TARGETS = [
  "AGENTS.md",
  "CLAUDE.md",
  "CONTRIBUTING.md",
  "README.md",
  "docs/README.md",
  "docs/ARCHITECTURE.md",
  "docs/FLOWS.md",
  "docs/spec-driven-dev.md",
  "docs/release-flow.md",
  "docs/guides",
  "docs/architecture",
  ".agents/skills/argos-data-import",
  ".agents/skills/argos-fix",
  ".agents/skills/argos-release",
  ".agents/skills/argos-review",
  ".agents/skills/argos-sdd",
  ".agents/skills/argos-storybook",
  ".agents/skills/argos-triage",
  ".agents/skills/bun-file-io",
  ".agents/skills/fork-sync",
  ".agents/skills/infs-image",
  ".agents/skills/mcp-acp-update",
  ".agents/skills/pi-update",
  ".agents/skills/react-doctor",
  "apps/mobile/AGENTS.md",
  "apps/mobile/.agents/skills",
  "distro",
];

const TEXT_EXTENSIONS = new Set([".md", ".mdc", ".txt"]);
const EXCLUDED_PREFIXES = ["docs/architecture/agent-text-audit/"];

type Rule = { id: string; pattern: RegExp; message: string };
type Violation = { file: string; line: number; rule: string; message: string; text: string };

const RULES: Rule[] = [
  {
    id: "pnpm-command",
    pattern: /\bpnpm\s+(?:run|test|install|add|exec|dlx|i)\b/g,
    message: "This repo uses Bun. Replace pnpm commands with the bun equivalent.",
  },
  {
    id: "npm-command",
    pattern: /\bnpm\s+(?:run|test|install|ci|exec)\b/g,
    message: "This repo uses Bun. Replace npm commands with the bun equivalent.",
  },
  {
    id: "yarn-command",
    pattern: /\byarn\s+(?:run|test|install|add|dlx)\b/g,
    message: "This repo uses Bun. Replace yarn commands with the bun equivalent.",
  },
  {
    id: "archives-destination",
    pattern: /docs\/archives/g,
    message: "Completed SDD folders are deleted, not archived. See docs/spec-driven-dev.md.",
  },
  {
    id: "missing-fff-tools",
    pattern: /\bfff MCP\b/g,
    message: "The fff MCP tools are not part of this project. Use the built-in search tools.",
  },
  {
    id: "foreign-lockfile",
    pattern: /pnpm-lock\.yaml/g,
    message: "The lockfile is bun.lock. Remove references to pnpm-lock.yaml.",
  },
];

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function collectFiles(targetPath: string, files: string[]): Promise<void> {
  const stats = await fs.stat(targetPath);
  if (stats.isFile()) {
    if (TEXT_EXTENSIONS.has(path.extname(targetPath))) files.push(targetPath);
    return;
  }
  if (!stats.isDirectory()) return;
  const entries = await fs.readdir(targetPath, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === "node_modules" || entry.name === "test-results") continue;
    await collectFiles(path.join(targetPath, entry.name), files);
  }
}

async function findViolations(): Promise<{ files: number; violations: Violation[] }> {
  const collected: string[] = [];
  for (const target of TARGETS) {
    const absolute = path.join(ROOT, target);
    if (!(await pathExists(absolute))) continue;
    await collectFiles(absolute, collected);
  }
  const filtered = collected.filter((filePath) => {
    const relative = path.relative(ROOT, filePath).split(path.sep).join("/");
    return !EXCLUDED_PREFIXES.some((prefix) => relative.startsWith(prefix));
  });
  const files = [...new Set(filtered)].sort();

  const violations: Violation[] = [];
  for (const filePath of files) {
    const source = await Bun.file(filePath).text();
    const lines = source.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (line.includes("agent-docs-ignore")) continue;
      for (const rule of RULES) {
        rule.pattern.lastIndex = 0;
        if (!rule.pattern.test(line)) continue;
        violations.push({
          file: path.relative(ROOT, filePath).split(path.sep).join("/"),
          line: index + 1,
          rule: rule.id,
          message: rule.message,
          text: line.trim(),
        });
      }
    }
  }
  return { files: files.length, violations };
}

const { files, violations } = await findViolations();
if (violations.length > 0) {
  const byRule = new Map<string, number>();
  for (const violation of violations) byRule.set(violation.rule, (byRule.get(violation.rule) ?? 0) + 1);
  const summary = [...byRule.entries()].map(([rule, count]) => `${rule}=${count}`).join(", ");
  console.error(`Agent docs guard failed: ${violations.length} stale instruction(s) in ${files} scanned file(s).`);
  console.error(`By rule: ${summary}`);
  for (const violation of violations) {
    console.error(`- [${violation.rule}] ${violation.file}:${violation.line}: ${violation.text}`);
    console.error(`  ${violation.message}`);
  }
  process.exit(1);
}

console.log(`Agent docs guard passed: ${files} agent-facing file(s) contain no banned stale commands or paths.`);
