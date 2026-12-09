import { homedir, hostname } from "node:os";

/**
 * Scrubs secrets and machine-identifying details out of text that may end up
 * in a public GitHub issue (log lines, error messages, stacks, stderr).
 *
 * Errs on the side of removing too much: a report missing a token is still
 * useful, a report leaking one is not.
 */
export interface RedactOptions {
  /** Home directory to replace with `~`. Defaults to the daemon user's home. */
  homeDir?: string;
  /** Machine hostname to replace with `<hostname>`. Defaults to `os.hostname()`. */
  machineName?: string;
}

const REDACTED = "<redacted>";

/** Provider keys and tokens with recognisable shapes. */
const TOKEN_PATTERNS: Array<RegExp> = [
  /\bsk-(?:ant-|proj-|or-)?[\w-]{12,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_\w{20,}/g,
  /\bxox[abpr]-[\w-]{10,}/g,
  /\bAIza[\w-]{20,}/g,
  /\bglpat-[\w-]{20,}/g,
  /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}/g,
];

/** `Bearer abc`, `Basic abc` in headers or messages. */
const AUTH_SCHEME_PATTERN = /\b(Bearer|Basic|Token)\s+[\w.~+/=-]{8,}/gi;

/** `apiKey: "..."`, `token=...`, `"password":"..."` and friends; keeps the key, drops the value. */
const SECRET_KEY_VALUE_PATTERN =
  /\b([\w-]*(?:api[_-]?key|apikey|secret|password|passwd|token|authorization|credential|cookie|session[_-]?key|pair(?:ing)?[_-]?code)[\w-]*)(["']?\s*[:=]\s*["']?)([^\s"',;&}\]]+)/gi;

const URL_PATTERN = /\b(?:https?|wss?):\/\/[^\s"'<>`)\]]+/gi;

/** Hosts that identify the user's own network rather than a public API. */
const PRIVATE_HOST_PATTERN =
  /(?:^|\.)(?:local|lan|home|internal|localdomain|ts\.net)$|^(?:10|127|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.|^\d{1,3}(?:\.\d{1,3}){3}$|^\[?[\da-f:]+\]?$/i;

const IPV4_PATTERN = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const KEEP_IPS = new Set(["127.0.0.1", "0.0.0.0"]);

/** Home directories of any user, for paths that don't start with this daemon's own home. */
const FOREIGN_HOME_PATTERNS: Array<RegExp> = [
  /\/home\/[^/\s"'`]+/g,
  /\/Users\/[^/\s"'`]+/g,
  /\b[A-Za-z]:\\+Users\\+[^\\\s"'`]+/g,
  /\b[A-Za-z]:\/Users\/[^/\s"'`]+/g,
];

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

function redactUrl(raw: string): string {
  // Trailing punctuation usually belongs to the sentence, not the URL.
  const trailing = /[.,:;!?]+$/.exec(raw)?.[0] ?? "";
  const candidate = trailing ? raw.slice(0, -trailing.length) : raw;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return raw;
  }
  const host = url.hostname === "localhost" ? url.host : PRIVATE_HOST_PATTERN.test(url.hostname) ? "<host>" : url.host;
  // Query strings and fragments carry tokens far more often than not.
  return `${url.protocol}//${host}${url.pathname}${trailing}`;
}

export function redactText(input: string, options: RedactOptions = {}): string {
  if (!input) {
    return input;
  }
  let text = input;

  text = text.replaceAll(URL_PATTERN, redactUrl);
  text = text.replaceAll(AUTH_SCHEME_PATTERN, (_match, scheme: string) => `${scheme} ${REDACTED}`);
  for (const pattern of TOKEN_PATTERNS) {
    text = text.replaceAll(pattern, REDACTED);
  }
  text = text.replaceAll(SECRET_KEY_VALUE_PATTERN, (match, key: string, separator: string, value: string) =>
    // Counts like `max_tokens: 4096` or `totalTokens=12` are not secrets.
    value === REDACTED || value.length < 4 || /^\d+$/.test(value) || /tokens$/i.test(key)
      ? match
      : `${key}${separator}${REDACTED}`,
  );

  const home = options.homeDir ?? safeHomeDir();
  if (home && home.length > 3) {
    const variants = new Set([home, home.replaceAll("\\", "/"), home.replaceAll("/", "\\")]);
    for (const variant of variants) {
      text = text.replaceAll(new RegExp(escapeRegExp(variant), "gi"), "~");
    }
  }
  for (const pattern of FOREIGN_HOME_PATTERNS) {
    text = text.replaceAll(pattern, "~");
  }

  text = text.replaceAll(IPV4_PATTERN, (ip) => (KEEP_IPS.has(ip) ? ip : "<ip>"));

  const machine = options.machineName ?? safeHostname();
  if (machine && machine.length >= 4) {
    text = text.replaceAll(new RegExp(String.raw`\b${escapeRegExp(machine)}\b`, "gi"), "<hostname>");
  }

  return text;
}

function safeHomeDir(): string {
  try {
    return homedir();
  } catch {
    return "";
  }
}

function safeHostname(): string {
  try {
    return hostname();
  } catch {
    return "";
  }
}
