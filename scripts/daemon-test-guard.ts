import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const DAEMON_ROOT = path.join(ROOT, "apps/daemon");

type Rule = { id: string; pattern: RegExp; message: string };
type Violation = { file: string; line: number; rule: string; message: string };

const RULES: Rule[] = [
  {
    id: "bun-test-no-hoisted",
    pattern: /\bvi\.hoisted\s*\(/g,
    message: "Bun's vi has no hoisted(). Use a plain module-level setup or dependency injection.",
  },
  {
    id: "bun-test-no-stub-env",
    pattern: /\bvi\.stubEnv\s*\(/g,
    message: "Bun's vi has no stubEnv(). Save and restore process.env explicitly.",
  },
  {
    id: "bun-test-no-stub-global",
    pattern: /\bvi\.stubGlobal\s*\(/g,
    message: "Bun's vi has no stubGlobal(). Save and restore the global explicitly.",
  },
  {
    id: "daemon-test-runner",
    pattern: /\bfrom\s+["']vitest["']/g,
    message: "Daemon tests run with bun test. Import from bun:test, not vitest.",
  },
];

async function collectTests(directory: string, files: string[]): Promise<void> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules") continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await collectTests(fullPath, files);
      continue;
    }
    if (/\.test\.tsx?$/.test(entry.name)) files.push(fullPath);
  }
}

const files: string[] = [];
try {
  await collectTests(DAEMON_ROOT, files);
} catch (error) {
  console.error(`Daemon test guard could not scan ${DAEMON_ROOT}: ${error.message}`);
  process.exit(1);
}

function git(args: string[]): string {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
}

function changedTestFiles(): string[] {
  const baseIndex = process.argv.indexOf("--base");
  const baseRef = baseIndex >= 0 ? process.argv[baseIndex + 1] : null;
  const changed = baseRef
    ? git(["diff", "--name-only", `${baseRef}...HEAD`]).split(/\r?\n/)
    : [
        ...git(["status", "--porcelain", "-uall"])
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => line.slice(3).trim())
          .map((file) => (file.includes(" -> ") ? file.split(" -> ").pop() : file)),
        ...git(["diff", "--name-only", "HEAD"]).split(/\r?\n/),
      ];
  return [
    ...new Set(
      changed
        .filter(Boolean)
        .map((file) => file.split(path.sep).join("/"))
        .filter((file) => /^apps\/daemon\/.*\.test\.tsx?$/.test(file)),
    ),
  ];
}

const changedTests = new Set(changedTestFiles());
const sources = new Map<string, string>();
const violations: Violation[] = [];
for (const filePath of files.sort()) {
  if (/^e2e-.*\.test\.tsx?$/.test(path.basename(filePath))) {
    violations.push({
      file: path.relative(ROOT, filePath).split(path.sep).join("/"),
      line: 1,
      rule: "e2e-not-discovered",
      message: "Standalone e2e harnesses must not end in .test.ts; use .ts so bun test does not discover them.",
    });
  }
  const source = await Bun.file(filePath).text();
  sources.set(filePath, source);
  const lines = source.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    for (const rule of RULES) {
      rule.pattern.lastIndex = 0;
      if (!rule.pattern.test(line)) continue;
      violations.push({
        file: path.relative(ROOT, filePath).split(path.sep).join("/"),
        line: index + 1,
        rule: rule.id,
        message: rule.message,
      });
    }
  }
}

const unsafeCastPattern = /\bas\s+(?:any|never)\b/;
for (const relative of changedTests) {
  const absolute = path.join(ROOT, relative);
  const source = sources.get(absolute);
  if (!source) continue;
  const lines = source.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    if (!unsafeCastPattern.test(lines[index])) continue;
    violations.push({
      file: relative,
      line: index + 1,
      rule: "test-unsafe-cast",
      message: "New daemon tests must not use `as any`/`as never`; type the stub or inject a narrow port.",
    });
  }
}

if (violations.length > 0) {
  console.error(`Daemon test guard failed: ${violations.length} unsupported API use(s).`);
  for (const violation of violations) {
    console.error(`- [${violation.rule}] ${violation.file}:${violation.line}: ${violation.message}`);
  }
  process.exit(1);
}

console.log(`Daemon test guard passed: ${files.length} test file(s) use the supported bun:test surface.`);
