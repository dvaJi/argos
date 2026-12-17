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
 * line, and the body starts after the next line that begins with `---`.
 *
 * Self-contained on purpose: the desktop skill discovery worker inlines it via
 * `splitFrontmatter.toString()`, so it must not reference anything outside.
 */
export function splitFrontmatter(input: string): { matter: string | null; content: string } {
  const text = input.charCodeAt(0) === 0xfe_ff ? input.slice(1) : input;
  if (!text.startsWith("---") || text.charAt(3) === "-") {
    return { matter: null, content: text };
  }
  const firstNewline = text.indexOf("\n");
  if (firstNewline === -1) {
    return { matter: "", content: "" };
  }
  const rest = text.slice(firstNewline + 1);
  const close = rest.startsWith("---") ? 0 : rest.indexOf("\n---");
  if (close === -1) {
    return { matter: rest, content: "" };
  }
  // Drop the "\r" of a CRLF line ending before the closing delimiter.
  const matter = rest.slice(0, close).replace(/\r$/, "");
  const afterClose = rest.indexOf("\n", close === 0 ? 0 : close + 1);
  const content = afterClose === -1 ? "" : rest.slice(afterClose + 1);
  return { matter, content };
}

/** Parses YAML frontmatter from a markdown string. Throws on invalid YAML. */
export function parseFrontmatter<T = Record<string, unknown>>(input: string): Frontmatter<T> {
  const { matter, content } = splitFrontmatter(input);
  const parsed: unknown = matter && matter.trim() ? parseYaml(matter) : null;
  const data = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  return { data: data as T, content };
}
