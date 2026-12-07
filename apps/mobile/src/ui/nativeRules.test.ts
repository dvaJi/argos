import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// Native view rules that TypeScript can't see. Breaking one throws while rendering on
// Android, which blanks the whole navigator.
const SRC = join(import.meta.dir, "..");

function tsxFiles(dir: string): Array<string> {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? tsxFiles(path) : name.endsWith(".tsx") ? [path] : [];
  });
}

test("every ScrollView wraps its content in a single ScrollViewContent", () => {
  const violations = tsxFiles(SRC).flatMap((file) => {
    const source = readFileSync(file, "utf8");
    return [...source.matchAll(/<ScrollView\b[^>]*>\s*<(\w+)/g)].flatMap((match) =>
      match[1] === "ScrollViewContent" ? [] : [`${relative(SRC, file)}: ScrollView child is <${match[1]}>`],
    );
  });
  expect(violations).toEqual([]);
});
