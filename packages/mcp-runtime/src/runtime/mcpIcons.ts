/**
 * MCP icon resolution (spec 2026-07-28, basic/index#icons).
 *
 * Servers advertise `icons: Icon[]` on their implementation info, tools,
 * prompts and resources. Icon metadata and bytes are untrusted, so the host
 * resolves them here (on the daemon, which is the side that can reach the
 * server) and hands the UI a validated `data:` URI that it renders through a
 * plain `<img>`:
 *
 * - only `https:` and `data:` sources; plain `http:` only for the server's
 *   own origin (local dev servers), everything else is rejected;
 * - for remote servers the icon must share the server's site; stdio servers
 *   have no origin, so any https icon is accepted;
 * - fetched without cookies or auth headers, redirects followed manually and
 *   only within the original origin;
 * - size-capped, time-boxed, and the content type is sniffed from magic bytes
 *   against a PNG / JPEG / WebP / SVG allowlist (the declared MIME type is
 *   advisory). SVGs with scripts or foreignObject are rejected.
 */

export interface McpIcon {
  src: string;
  mimeType?: string;
  sizes?: Array<string>;
  theme?: "light" | "dark";
}

/** Resolved icons as `data:` URIs: one per theme variant the server offered. */
export interface McpIconSet {
  default?: string;
  light?: string;
  dark?: string;
}

export interface McpIconPolicy {
  /** URL of a remote (http/sse) server; omitted for stdio and in-memory servers. */
  serverUrl?: string;
}

export interface McpIconDeps {
  fetch?: typeof fetch;
}

export const MAX_ICON_BYTES = 256 * 1024;
const FETCH_TIMEOUT_MS = 4000;
const MAX_REDIRECTS = 3;
const MAX_CANDIDATES_PER_THEME = 3;
const TARGET_ICON_SIZE = 32;
const CACHE_LIMIT = 500;
const FAILURE_TTL_MS = 10 * 60_000;
const DEFAULT_DEADLINE_MS = 1500;

type SniffedType = "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";

/** Normalize the untrusted `icons` field into well-formed entries. */
export function parseMcpIcons(raw: unknown): Array<McpIcon> {
  if (!Array.isArray(raw)) {
    return [];
  }
  const icons: Array<McpIcon> = [];
  for (const entry of raw.slice(0, 32)) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const view = entry as Record<string, unknown>;
    if (typeof view.src !== "string" || !view.src.trim()) {
      continue;
    }
    icons.push({
      src: view.src.trim(),
      mimeType: typeof view.mimeType === "string" ? view.mimeType : undefined,
      sizes: Array.isArray(view.sizes) ? view.sizes.filter((size): size is string => typeof size === "string") : undefined,
      theme: view.theme === "light" || view.theme === "dark" ? view.theme : undefined,
    });
  }
  return icons;
}

function sizeScore(icon: McpIcon): number {
  const sizes = icon.sizes ?? [];
  if (sizes.some((size) => size.toLowerCase() === "any")) {
    return 0;
  }
  let best = Number.POSITIVE_INFINITY;
  for (const size of sizes) {
    const match = /^(\d+)x(\d+)$/i.exec(size.trim());
    if (!match) {
      continue;
    }
    const width = Number(match[1]);
    // Prefer icons at or above the render size; upscaling looks worse.
    const score = width >= TARGET_ICON_SIZE ? width - TARGET_ICON_SIZE : (TARGET_ICON_SIZE - width) * 2;
    best = Math.min(best, score);
  }
  // Unknown size: usable, but after any icon that declares a fitting size.
  return Number.isFinite(best) ? best : 64;
}

/** Group icons by theme, best-fitting size first. */
export function rankMcpIcons(icons: Array<McpIcon>): Record<keyof McpIconSet, Array<McpIcon>> {
  const groups: Record<keyof McpIconSet, Array<McpIcon>> = { default: [], light: [], dark: [] };
  for (const icon of icons) {
    groups[icon.theme ?? "default"].push(icon);
  }
  for (const key of Object.keys(groups) as Array<keyof McpIconSet>) {
    groups[key] = groups[key].toSorted((a, b) => sizeScore(a) - sizeScore(b)).slice(0, MAX_CANDIDATES_PER_THEME);
  }
  return groups;
}

function siteOf(hostname: string): string {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (/^[\d.]+$/.test(host) || host.includes(":")) {
    return host;
  }
  return host.split(".").slice(-2).join(".");
}

function parseUrl(value: string | undefined): URL | null {
  if (!value) {
    return null;
  }
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** Whether `iconUrl` may be fetched for a server at `policy.serverUrl`. */
export function isIconUrlAllowed(iconUrl: URL, policy: McpIconPolicy): boolean {
  if (iconUrl.username || iconUrl.password) {
    return false;
  }
  const server = parseUrl(policy.serverUrl);
  const serverIsWeb = server && (server.protocol === "https:" || server.protocol === "http:");
  if (iconUrl.protocol === "http:") {
    // Plain http only when it is literally the server's own origin.
    return Boolean(serverIsWeb && server.origin === iconUrl.origin);
  }
  if (iconUrl.protocol !== "https:") {
    return false;
  }
  if (!serverIsWeb) {
    return true;
  }
  return siteOf(server.hostname) === siteOf(iconUrl.hostname);
}

export function sniffImageType(bytes: Uint8Array): SniffedType | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    String.fromCodePoint(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCodePoint(...bytes.subarray(8, 12)) === "WEBP"
  ) {
    return "image/webp";
  }
  const head = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.subarray(0, 1024))
    .replace(/^﻿/, "")
    .trimStart()
    .toLowerCase();
  if (head.startsWith("<svg") || ((head.startsWith("<?xml") || head.startsWith("<!")) && head.includes("<svg"))) {
    return "image/svg+xml";
  }
  return null;
}

function isSafeSvg(bytes: Uint8Array): boolean {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes).toLowerCase();
  return !text.includes("<script") && !text.includes("<foreignobject") && !/\son[a-z]+\s*=/.test(text);
}

/** Validate bytes and wrap them in a canonical `data:` URI, or null if unacceptable. */
export function toValidatedDataUri(bytes: Uint8Array): string | null {
  if (bytes.length === 0 || bytes.length > MAX_ICON_BYTES) {
    return null;
  }
  const type = sniffImageType(bytes);
  if (!type) {
    return null;
  }
  if (type === "image/svg+xml" && !isSafeSvg(bytes)) {
    return null;
  }
  return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
}

function decodeDataUri(src: string): Uint8Array | null {
  const comma = src.indexOf(",");
  if (comma < 0) {
    return null;
  }
  const meta = src.slice(5, comma).toLowerCase();
  const payload = src.slice(comma + 1);
  // base64 inflates by 4/3; reject obviously oversized payloads before decoding.
  if (payload.length > MAX_ICON_BYTES * 2) {
    return null;
  }
  try {
    return meta.split(";").includes("base64")
      ? new Uint8Array(Buffer.from(payload, "base64"))
      : new TextEncoder().encode(decodeURIComponent(payload));
  } catch {
    return null;
  }
}

async function readCapped(response: Response): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_ICON_BYTES) {
    return null;
  }
  if (!response.body) {
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Array<Uint8Array> = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > MAX_ICON_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function fetchIconBytes(url: URL, policy: McpIconPolicy, deps: McpIconDeps): Promise<Uint8Array | null> {
  const doFetch = deps.fetch ?? fetch;
  const origin = url.origin;
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (current.origin !== origin || !isIconUrlAllowed(current, policy)) {
      return null;
    }
    const response = await doFetch(current.toString(), {
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      headers: { accept: "image/png,image/jpeg,image/webp,image/svg+xml" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      const next = location ? parseUrl(new URL(location, current).toString()) : null;
      if (!next) {
        return null;
      }
      current = next;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    return await readCapped(response);
  }
  return null;
}

type CacheEntry = { value: Promise<string | null>; failedAt?: number };
const cache = new Map<string, CacheEntry>();

function cacheKey(src: string, policy: McpIconPolicy): string {
  if (src.startsWith("data:")) {
    return src;
  }
  const server = parseUrl(policy.serverUrl);
  return `${server ? siteOf(server.hostname) : "-"}|${src}`;
}

/** Resolve one icon source to a validated `data:` URI (cached), or null. */
export function resolveMcpIconSource(src: string, policy: McpIconPolicy, deps: McpIconDeps = {}): Promise<string | null> {
  const key = cacheKey(src, policy);
  const hit = cache.get(key);
  if (hit && (hit.failedAt === undefined || Date.now() - hit.failedAt < FAILURE_TTL_MS)) {
    return hit.value;
  }
  const entry: CacheEntry = { value: Promise.resolve(null) };
  entry.value = (async () => {
    if (src.toLowerCase().startsWith("data:")) {
      const bytes = decodeDataUri(src);
      return bytes ? toValidatedDataUri(bytes) : null;
    }
    const url = parseUrl(src);
    if (!url || !isIconUrlAllowed(url, policy)) {
      return null;
    }
    const bytes = await fetchIconBytes(url, policy, deps).catch(() => null);
    return bytes ? toValidatedDataUri(bytes) : null;
  })().then((value) => {
    if (value === null) {
      entry.failedAt = Date.now();
    }
    return value;
  });
  cache.set(key, entry);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
  return entry.value;
}

/**
 * Resolve the best icon per theme; undefined when nothing usable was offered.
 *
 * Callers listing servers should not wait on slow icon hosts: past
 * `deadlineMs` this returns what it has (usually nothing) while the fetches
 * keep going and warm the cache for the next listing.
 */
export async function resolveMcpIcons(
  raw: unknown,
  policy: McpIconPolicy,
  deps: McpIconDeps & { deadlineMs?: number } = {},
): Promise<McpIconSet | undefined> {
  const work = resolveMcpIconsNow(raw, policy, deps);
  const deadlineMs = deps.deadlineMs ?? DEFAULT_DEADLINE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), deadlineMs);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function resolveMcpIconsNow(
  raw: unknown,
  policy: McpIconPolicy,
  deps: McpIconDeps,
): Promise<McpIconSet | undefined> {
  const icons = parseMcpIcons(raw);
  if (icons.length === 0) {
    return undefined;
  }
  const ranked = rankMcpIcons(icons);
  const result: McpIconSet = {};
  await Promise.all(
    (Object.keys(ranked) as Array<keyof McpIconSet>).map(async (theme) => {
      for (const icon of ranked[theme]) {
        const resolved = await resolveMcpIconSource(icon.src, policy, deps);
        if (resolved) {
          result[theme] = resolved;
          return;
        }
      }
    }),
  );
  return result.default || result.light || result.dark ? result : undefined;
}

export function clearMcpIconCacheForTests(): void {
  cache.clear();
}
