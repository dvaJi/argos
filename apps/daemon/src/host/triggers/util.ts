import os from "node:os";

export function parseDuration(value: string | undefined, fallbackMs: number, minMs = 0): number {
  if (!value) {
    return fallbackMs;
  }
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/i.exec(value.trim());
  if (!match) {
    return fallbackMs;
  }
  const amount = Number.parseFloat(match[1]);
  const unit = (match[2] ?? "ms").toLowerCase();
  const factor = unit === "h" ? 3_600_000 : unit === "m" ? 60_000 : unit === "s" ? 1000 : 1;
  return Math.max(minMs, Math.round(amount * factor));
}

export function readPath(root: unknown, dotted: string): unknown {
  let current: unknown = root;
  for (const raw of dotted.split(".")) {
    if (current === null || current === undefined) {
      return undefined;
    }
    if (Array.isArray(current)) {
      const index = Number.parseInt(raw, 10);
      current = Number.isInteger(index) ? current[index] : undefined;
      continue;
    }
    if (typeof current !== "object") {
      return undefined;
    }
    current = (current as Record<string, unknown>)[raw];
  }
  return current;
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

function testOperator(actual: unknown, operator: string, expected: unknown): boolean {
  switch (operator) {
    case "eq":
      return sameValue(actual, expected);
    case "ne":
      return !sameValue(actual, expected);
    case "in":
      return Array.isArray(expected) && expected.some((item) => sameValue(actual, item));
    case "gt":
      return typeof actual === "number" && typeof expected === "number" && actual > expected;
    case "gte":
      return typeof actual === "number" && typeof expected === "number" && actual >= expected;
    case "lt":
      return typeof actual === "number" && typeof expected === "number" && actual < expected;
    case "lte":
      return typeof actual === "number" && typeof expected === "number" && actual <= expected;
    case "exists":
      return expected === false ? actual === null || actual === undefined : actual !== null && actual !== undefined;
    case "contains":
      if (typeof actual === "string" && typeof expected === "string") {
        return actual.includes(expected);
      }
      return (
        Array.isArray(actual) &&
        actual.some((item) => {
          if (sameValue(item, expected)) {
            return true;
          }
          if (item === null || typeof item !== "object" || expected === null || typeof expected !== "object") {
            return false;
          }
          return Object.entries(expected as Record<string, unknown>).every(([key, value]) =>
            sameValue((item as Record<string, unknown>)[key], value),
          );
        })
      );
    case "regex": {
      if (typeof actual !== "string" || typeof expected !== "string") {
        return false;
      }
      try {
        return new RegExp(expected).test(actual);
      } catch {
        return false;
      }
    }
    default:
      return false;
  }
}

/** Every key must match. A plain value is equality; an object is a set of operators. */
export function matchesWhen(context: unknown, when: Record<string, unknown> | undefined): boolean {
  if (!when || Object.keys(when).length === 0) {
    return true;
  }
  for (const [path, condition] of Object.entries(when)) {
    const actual = readPath(context, path);
    if (
      condition !== null &&
      typeof condition === "object" &&
      !Array.isArray(condition) &&
      Object.keys(condition as Record<string, unknown>).some((key) =>
        ["eq", "ne", "in", "gt", "gte", "lt", "lte", "exists", "contains", "regex"].includes(key),
      )
    ) {
      const operators = condition as Record<string, unknown>;
      for (const [operator, expected] of Object.entries(operators)) {
        if (!testOperator(actual, operator, expected)) {
          return false;
        }
      }
      continue;
    }
    if (!sameValue(actual, condition)) {
      return false;
    }
  }
  return true;
}

/**
 * Replaces `{{path}}` placeholders whose first segment is a key of the context
 * (payload, event, source, ...). Anything else, such as Helm or Go templates, is
 * left as written, and `templated` stays false unless a known placeholder was used.
 */
export function renderTemplate(template: string, context: unknown): { text: string; templated: boolean } {
  const roots =
    context !== null && typeof context === "object" ? new Set(Object.keys(context as Record<string, unknown>)) : null;
  let templated = false;
  const text = template.replaceAll(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, path: string) => {
    const root = path.split(".")[0];
    if (!roots?.has(root)) {
      return match;
    }
    templated = true;
    const value = readPath(context, path);
    if (value === undefined || value === null) {
      return "";
    }
    return typeof value === "string" ? value : JSON.stringify(value);
  });
  return { text, templated };
}

/** Only variables with this prefix may be read by trigger configs. */
const TRIGGER_ENV_PREFIX = "ARGOS_TRIGGER_";

const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Throws when a value references a variable outside the ARGOS_TRIGGER_ prefix. */
function assertAllowedEnvRefs(value: string | undefined): void {
  if (!value) {
    return;
  }
  for (const match of value.matchAll(ENV_REF)) {
    if (!match[1].startsWith(TRIGGER_ENV_PREFIX)) {
      throw new Error(
        `Environment variable ${match[1]} cannot be used here; only names starting with ${TRIGGER_ENV_PREFIX} are allowed.`,
      );
    }
  }
}

/** ${ARGOS_TRIGGER_NAME} reads the daemon environment; anything else is literal text or an error. */
export function resolveEnvRefs(value: string): string {
  assertAllowedEnvRefs(value);
  return value.replaceAll(ENV_REF, (_match, name: string) => {
    const resolved = process.env[name];
    if (resolved === undefined) {
      throw new Error(`Environment variable ${name} is not set.`);
    }
    return resolved;
  });
}

/** Builds request headers from config, resolving ${ARGOS_TRIGGER_*} references. */
export function buildAuthHeaders(
  config: { headers?: Record<string, string>; token?: string; tokenHeader?: string },
  base: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = { ...base };
  for (const [name, value] of Object.entries(config.headers ?? {})) {
    headers[name] = resolveEnvRefs(value);
  }
  if (config.token) {
    const token = resolveEnvRefs(config.token);
    headers[config.tokenHeader ?? "authorization"] = config.tokenHeader ? token : `Bearer ${token}`;
  }
  return headers;
}

/** Validation helper for configs that carry a token or headers. */
export function assertConfigEnvRefs(config: { headers?: Record<string, string>; token?: string }): void {
  assertAllowedEnvRefs(config.token);
  for (const value of Object.values(config.headers ?? {})) {
    assertAllowedEnvRefs(value);
  }
}

export function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}\n… (${value.length - max} more characters)`;
}

export function lineDiff(
  previous: string,
  next: string,
  maxLines = 30,
): { added: Array<string>; removed: Array<string> } {
  const before = new Set(previous.split("\n"));
  const after = new Set(next.split("\n"));
  return {
    added: next
      .split("\n")
      .filter((line) => !before.has(line))
      .slice(0, maxLines),
    removed: previous
      .split("\n")
      .filter((line) => !after.has(line))
      .slice(0, maxLines),
  };
}

/** A small environment for owner-authored commands: no provider keys, no tokens. */
export function commandEnv(): Record<string, string> {
  const keep = [
    "PATH",
    "HOME",
    "USERPROFILE",
    "SystemRoot",
    "SYSTEMROOT",
    "ComSpec",
    "COMSPEC",
    "PATHEXT",
    "TEMP",
    "TMP",
    "SHELL",
    "LANG",
    "LC_ALL",
    "TERM",
  ];
  const env: Record<string, string> = {};
  for (const key of keep) {
    const value = process.env[key];
    if (value !== undefined) {
      env[key] = value;
    }
  }
  if (!env.HOME && !env.USERPROFILE) {
    env.HOME = os.homedir();
  }
  return env;
}

export function splitCommandLine(command: string): Array<string> {
  const parts: Array<string> = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (const char of command) {
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        parts.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) {
    parts.push(current);
  }
  return parts;
}

const MAX_LABEL = 160;

/** One line that tells runs of the same trigger apart: an issue title, a file name, a changed value. */
export function describeEvent(event: { type: string; payload: unknown }): string {
  const at = (dotted: string) => readPath(event.payload, dotted);
  const subject = at("body.issue") ? "body.issue" : "body.pull_request";
  const title = at(`${subject}.title`);
  const number = at(`${subject}.number`);
  const action = at("body.action");
  const names = at("names");
  const detail =
    typeof title === "string"
      ? [typeof number === "number" && `#${number}`, title, typeof action === "string" && `(${action})`]
          .filter(Boolean)
          .join(" ")
      : [
          at("name"),
          Array.isArray(names) ? names.join(", ") : undefined,
          at("line"),
          at("value"),
          at("body.title"),
          at("body.message"),
          at("body.action"),
          at("headers.x-github-event"),
          at("url"),
        ].find((value) => typeof value === "string" && value.trim());
  const label = String(detail ?? event.type)
    .replaceAll(/\s+/g, " ")
    .trim();
  return label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 1)}…` : label;
}
