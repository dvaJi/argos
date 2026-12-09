import { mkdirSync } from "node:fs";
import { open, rename, rm, stat } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { format } from "node:util";

/**
 * Keeps the daemon's recent console output so it can be attached to issue
 * reports. A remote daemon usually logs to journald or a terminal the user
 * cannot reach from the app; without this the UI has nothing to show.
 *
 * Every `console.*` call is captured (ACP and pi stderr are forwarded through
 * `console.error`), kept in an in-memory ring buffer, and appended to
 * `<logsDir>/daemon.log` with one rotated copy. Output still reaches the real
 * console: the desktop sidecar manager parses stdout.
 */

export type CapturedLogLevel = "debug" | "info" | "warn" | "error";

export interface CapturedLogLine {
  ts: number;
  level: CapturedLogLevel;
  text: string;
}

const RING_CAPACITY = 2000;
const MAX_LINE_CHARS = 4000;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const FLUSH_DELAY_MS = 500;
export const DAEMON_LOG_FILE_NAME = "daemon.log";

const ring: Array<CapturedLogLine> = [];
let ringStart = 0;
let installed = false;
let logFilePath: string | null = null;
let pending: Array<string> = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing: Promise<void> = Promise.resolve();
let handle: FileHandle | null = null;
let bytesWritten = 0;

function push(line: CapturedLogLine): void {
  if (ring.length < RING_CAPACITY) {
    ring.push(line);
    return;
  }
  ring[ringStart] = line;
  ringStart = (ringStart + 1) % RING_CAPACITY;
}

/** Captured lines, oldest first. */
export function getCapturedLogs(filter?: { since?: number; until?: number }): Array<CapturedLogLine> {
  const ordered = ringStart === 0 ? ring.slice() : [...ring.slice(ringStart), ...ring.slice(0, ringStart)];
  if (!filter) {
    return ordered;
  }
  const since = filter.since ?? Number.NEGATIVE_INFINITY;
  const until = filter.until ?? Number.POSITIVE_INFINITY;
  return ordered.filter((line) => line.ts >= since && line.ts <= until);
}

export function getDaemonLogFilePath(): string | null {
  return logFilePath;
}

export function recordLogLine(level: CapturedLogLevel, args: Array<unknown>): void {
  let text: string;
  try {
    text = format(...args);
  } catch {
    text = args.map(String).join(" ");
  }
  if (text.length > MAX_LINE_CHARS) {
    text = `${text.slice(0, MAX_LINE_CHARS)}… [${text.length - MAX_LINE_CHARS} chars truncated]`;
  }
  const line: CapturedLogLine = { ts: Date.now(), level, text };
  push(line);
  if (logFilePath) {
    pending.push(`${new Date(line.ts).toISOString()} ${level.toUpperCase()} ${text}\n`);
    scheduleFlush();
  }
}

function scheduleFlush(): void {
  if (flushTimer) {
    return;
  }
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushing = flushing.then(writePending, writePending);
  }, FLUSH_DELAY_MS);
  flushTimer.unref?.();
}

async function writePending(): Promise<void> {
  if (!logFilePath || pending.length === 0) {
    return;
  }
  const chunk = pending.join("");
  pending = [];
  try {
    if (!handle) {
      handle = await open(logFilePath, "a");
      bytesWritten = (await stat(logFilePath)).size;
    }
    if (bytesWritten + chunk.length > MAX_FILE_BYTES) {
      await handle.close();
      handle = null;
      const rotated = `${logFilePath}.1`;
      await rm(rotated, { force: true });
      await rename(logFilePath, rotated);
      handle = await open(logFilePath, "a");
      bytesWritten = 0;
    }
    await handle.write(chunk);
    bytesWritten += Buffer.byteLength(chunk);
  } catch {
    // Logging must never take the daemon down; the ring buffer still has the lines.
    handle = null;
  }
}

/** Write anything still buffered. Call before a graceful exit. */
export async function flushCapturedLogs(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  flushing = flushing.then(writePending, writePending);
  await flushing;
}

/**
 * Patch `console.*` to also record into the capture. Idempotent; the file sink
 * is optional (tests pass no `logsDir`).
 */
export function installLogCapture(options: { logsDir?: string } = {}): void {
  if (options.logsDir && !logFilePath) {
    try {
      mkdirSync(options.logsDir, { recursive: true });
      logFilePath = join(options.logsDir, DAEMON_LOG_FILE_NAME);
    } catch {
      logFilePath = null;
    }
  }
  if (installed) {
    return;
  }
  installed = true;

  const wrap = (method: "log" | "info" | "warn" | "error" | "debug", level: CapturedLogLevel) => {
    const original = console[method].bind(console);
    console[method] = (...args: Array<unknown>) => {
      recordLogLine(level, args);
      original(...args);
    };
  };
  wrap("log", "info");
  wrap("info", "info");
  wrap("warn", "warn");
  wrap("error", "error");
  wrap("debug", "debug");
}

/** Test helper: clear the ring buffer. */
export function resetCapturedLogsForTests(): void {
  ring.length = 0;
  ringStart = 0;
  pending = [];
}

const LOG_LINE_PATTERN = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) (DEBUG|INFO|WARN|ERROR) (.*)$/;

/** Parse `daemon.log` text; lines without a timestamp (stack frames) belong to the entry above. */
export function parseLogFileText(text: string): Array<CapturedLogLine> {
  const entries: Array<CapturedLogLine> = [];
  for (const raw of text.split("\n")) {
    if (!raw) {
      continue;
    }
    const match = LOG_LINE_PATTERN.exec(raw);
    if (match) {
      entries.push({
        ts: Date.parse(match[1] ?? ""),
        level: unsafeLevel(match[2] ?? "INFO"),
        text: match[3] ?? "",
      });
    } else if (entries.length > 0) {
      const last = entries.at(-1);
      if (last) {
        last.text += `\n${raw}`;
      }
    }
  }
  return entries;
}

function unsafeLevel(value: string): CapturedLogLevel {
  const lower = value.toLowerCase();
  return lower === "debug" || lower === "warn" || lower === "error" ? lower : "info";
}

/**
 * Log lines in a time window, falling back to `daemon.log` (and its rotated
 * copy) for whatever the ring buffer no longer holds: after a restart, or once
 * a busy daemon has pushed the lines out.
 */
export async function getLogsInWindow(window: { since: number; until: number }): Promise<Array<CapturedLogLine>> {
  const ringLines = getCapturedLogs();
  const fromRing = ringLines.filter((line) => line.ts >= window.since && line.ts <= window.until);
  const oldestInRing = ringLines[0]?.ts ?? Number.POSITIVE_INFINITY;
  if (!logFilePath || oldestInRing <= window.since) {
    return fromRing;
  }
  await flushCapturedLogs();
  const fromFile: Array<CapturedLogLine> = [];
  for (const path of [`${logFilePath}.1`, logFilePath]) {
    try {
      const file = Bun.file(path);
      if (!(await file.exists())) {
        continue;
      }
      for (const line of parseLogFileText(await file.text())) {
        // The ring has everything from its oldest line on; the file fills in before that.
        if (line.ts >= window.since && line.ts <= window.until && line.ts < oldestInRing) {
          fromFile.push(line);
        }
      }
    } catch {
      // An unreadable log file only means fewer lines in the report.
    }
  }
  return [...fromFile, ...fromRing];
}

/** Test helper: point the file sink at a directory without patching console. */
export function setLogFileForTests(path: string | null): void {
  logFilePath = path;
  handle = null;
}
