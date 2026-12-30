import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { colors, proseHeadings, radius, size, tileTones, typography } from "./theme";

// Design-system drift guard: colors, text styles, radii and icon sizes come from theme.ts.
// A literal one in a screen or component fails here, with the file and line to fix.

const SRC = join(import.meta.dir, "..");

const RULES: Array<{ name: string; pattern: RegExp; fix: string }> = [
  { name: "hex color", pattern: /["'`]#[0-9a-fA-F]{3,8}["'`]/, fix: "use a `colors` token" },
  // Any digit inside the braces: catches `{14}` and `{wide ? 20 : 17}` alike.
  { name: "font size", pattern: /fontSize=\{[^}]*\b\d/, fix: "spread a `typography` style" },
  { name: "line height", pattern: /lineHeight=\{[^}]*\b\d/, fix: "spread a `typography` style" },
  { name: "corner radius", pattern: /cornerRadius: \d/, fix: "use a `radius` token" },
  { name: "icon size", pattern: /<Icon[^>]*size=\{\d/, fix: "use a `size.icon` token" },
];

function sourceFiles(dir: string): Array<string> {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return sourceFiles(path);
    }
    return /\.tsx?$/.test(name) && !name.endsWith(".test.ts") && name !== "theme.ts" ? [path] : [];
  });
}

describe("design tokens", () => {
  test("screens and components use theme tokens, not literals", () => {
    const violations: Array<string> = [];
    for (const file of sourceFiles(SRC)) {
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          for (const rule of RULES) {
            if (rule.pattern.test(line)) {
              violations.push(`${relative(SRC, file)}:${index + 1} ${rule.name}: ${rule.fix}`);
            }
          }
        });
    }
    expect(violations).toEqual([]);
  });

  test("colors are valid hex values", () => {
    for (const value of [...Object.values(colors), ...tileTones.flatMap((tone) => [tone.surface, tone.text])]) {
      expect(value).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  test("text styles keep line height above font size", () => {
    for (const style of [...Object.values(typography), ...proseHeadings]) {
      expect(style.lineHeight).toBeGreaterThan(style.fontSize);
    }
  });

  test("controls stay at or above the touch target", () => {
    expect(size.control).toBeGreaterThanOrEqual(size.hitTarget);
    expect(size.button).toBeGreaterThanOrEqual(size.hitTarget);
    expect(radius.pill).toBeGreaterThan(size.composer);
  });
});
