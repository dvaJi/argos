import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const DAEMON_ROOT = path.join(ROOT, "apps/daemon");

const RULES = [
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

async function collectTests(directory, files) {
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

const files = [];
try {
  await collectTests(DAEMON_ROOT, files);
} catch (error) {
  console.error(`Daemon test guard could not scan ${DAEMON_ROOT}: ${error.message}`);
  process.exit(1);
}

const violations = [];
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

if (violations.length > 0) {
  console.error(`Daemon test guard failed: ${violations.length} unsupported API use(s).`);
  for (const violation of violations) {
    console.error(`- [${violation.rule}] ${violation.file}:${violation.line}: ${violation.message}`);
  }
  process.exit(1);
}

console.log(`Daemon test guard passed: ${files.length} test file(s) use the supported bun:test surface.`);
