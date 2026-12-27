import { parse as parseYaml } from "yaml";

export interface Frontmatter<T = Record<string, unknown>> {
  /** Parsed YAML frontmatter (`{}` when there is none). */
  data: T;
  /** Body after the closing `---` line. */
  content: string;
}

/**
 * Splits `---`-delimited frontmatter from a markdown string, following
 * gray-matter's rules: a BOM is ignored, the opening `---` must be the first
 * line, and the body starts after the next `---` line.
 *
 * Self-contained on purpose: the desktop skill discovery worker inlines it via
 * `splitFrontmatter.toString()`, so it must not reference anything outside.
 */
export function splitFrontmatter(input: string): { matter: string | null; content: string } {
  const text = input.charCodeAt(0) === 0xfe_ff ? input.slice(1) : input;
  const firstNewline = text.indexOf("\n");
  const firstLine = (firstNewline === -1 ? text : text.slice(0, firstNewline)).replace(/\r$/, "").trimEnd();
  if (firstLine !== "---") {
    return { matter: null, content: text };
  }
  if (firstNewline === -1) {
    return { matter: "", content: "" };
  }
  const rest = text.slice(firstNewline + 1);
  let closeStart = -1;
  let contentStart = -1;
  for (let lineStart = 0; lineStart <= rest.length;) {
    const newline = rest.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? rest.length : newline;
    const line = rest.slice(lineStart, lineEnd).replace(/\r$/, "").trimEnd();
    if (line === "---") {
      closeStart = lineStart;
      contentStart = newline === -1 ? rest.length : newline + 1;
      break;
    }
    if (newline === -1) {
      break;
    }
    lineStart = newline + 1;
  }
  if (closeStart === -1) {
    return { matter: rest, content: "" };
  }
  // Drop the newline (and "\r" for CRLF) before the closing delimiter.
  const matter = closeStart === 0 ? "" : rest.slice(0, closeStart - 1).replace(/\r$/, "");
  return { matter, content: rest.slice(contentStart) };
}

/** Parses YAML frontmatter from a markdown string. Throws on invalid YAML. */
export function parseFrontmatter<T = Record<string, unknown>>(input: string): Frontmatter<T> {
  const { matter, content } = splitFrontmatter(input);
  const parsed: unknown = matter && matter.trim() ? parseYaml(matter) : null;
  const data = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  return { data: data as T, content };
}
