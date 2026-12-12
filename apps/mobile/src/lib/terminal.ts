// A shell on the server, shown as plain text. Output arrives as base64 PTY bytes with escape
// sequences; the phone keeps a capped buffer of lines with colors and cursor moves dropped,
// enough to run commands and read their output (not full-screen programs like vim).
import type { ArgosClient } from "./argos";

/** The part of the client the terminal routes need (tests pass a fake). */
type RouteClient = Pick<ArgosClient, "route">;

export const TERMINAL_EVENTS = ["terminal.output", "terminal.exit"];

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_VALUE = new Map([...BASE64].map((char, index) => [char, index]));

/** Base64 to bytes, by hand: Hermes builds differ on `atob`. */
export function base64ToBytes(text: string): Uint8Array {
  const clean = text.replaceAll(/[^A-Za-z0-9+/]/g, "");
  const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let length = 0;
  for (const char of clean) {
    buffer = (buffer << 6) | (BASE64_VALUE.get(char) ?? 0);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[length] = (buffer >> bits) & 0xff;
      length += 1;
    }
  }
  return bytes.subarray(0, length);
}

/**
 * Decodes UTF-8 across chunks: a character split between two chunks waits in `pending`.
 * Returns the text and the bytes to prepend to the next chunk.
 */
export function decodeUtf8(bytes: Uint8Array): { text: string; pending: Uint8Array } {
  let text = "";
  let index = 0;
  while (index < bytes.length) {
    const lead = bytes[index] ?? 0;
    const size = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
    if (index + size > bytes.length) {
      return { text, pending: bytes.slice(index) };
    }
    let code = size === 1 ? lead : lead & (0xff >> (size + 1));
    for (let offset = 1; offset < size; offset += 1) {
      code = (code << 6) | ((bytes[index + offset] ?? 0) & 0x3f);
    }
    text += size === 1 && lead >= 0x80 ? "�" : String.fromCodePoint(code);
    index += size;
  }
  return { text, pending: new Uint8Array(0) };
}

/** Escape sequences: CSI (`ESC [ … letter`), OSC (`ESC ] … BEL/ST`) and two-character escapes. */
// oxlint-disable-next-line no-control-regex -- terminal escape codes are control characters
const ESCAPES = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
// oxlint-disable-next-line no-control-regex -- erase-screen sequences
const CLEAR_SCREEN = /\u001b\[(?:2|3)?J|\u001bc/;

export const MAX_LINES = 2000;

/**
 * Plain-text terminal screen: finished lines, the line being written, and whether a carriage
 * return moved back to its start (the next character then starts the line over, as progress
 * bars and prompts redraw it).
 */
export type TerminalText = { lines: Array<string>; partial: string; atLineStart: boolean };

export const EMPTY_TERMINAL: TerminalText = { lines: [], partial: "", atLineStart: false };

/** Applies a decoded output chunk: newlines, carriage returns, backspaces and screen clears. */
export function applyOutput(screen: TerminalText, chunk: string): TerminalText {
  let { lines, atLineStart } = screen;
  let current = screen.partial;
  let text = chunk;
  if (CLEAR_SCREEN.test(text)) {
    // Keep only what follows the last clear.
    text = text.split(CLEAR_SCREEN).at(-1) ?? "";
    lines = [];
    current = "";
    atLineStart = false;
  }
  const added: Array<string> = [];
  for (const char of text.replaceAll(ESCAPES, "")) {
    if (char === "\n") {
      added.push(current);
      current = "";
      atLineStart = false;
    } else if (char === "\r") {
      atLineStart = true;
    } else if (char === "\b") {
      current = current.slice(0, -1);
    } else if (char >= " " || char === "\t") {
      current = atLineStart ? char : current + char;
      atLineStart = false;
    }
  }
  if (added.length > 0) {
    lines = [...lines, ...added];
    if (lines.length > MAX_LINES) {
      lines = lines.slice(lines.length - MAX_LINES);
    }
  }
  return { lines, partial: current, atLineStart };
}

export type TerminalInfo = { terminalId: string; shell: string; cwd: string };

export async function createTerminal(
  client: RouteClient,
  cwd: string,
  size: { cols: number; rows: number } = { cols: 80, rows: 40 },
): Promise<TerminalInfo> {
  return client.route<TerminalInfo>("terminal.create", { cwd, ...size });
}

export async function resizeTerminal(
  client: RouteClient,
  terminalId: string,
  size: { cols: number; rows: number },
): Promise<void> {
  await client.route("terminal.resize", { terminalId, ...size });
}

/** Terminals running on the server, for reattaching to one this phone started earlier. */
export async function listTerminals(
  client: RouteClient,
): Promise<Array<TerminalInfo & { exitStatus: { exitCode: number | null } | null }>> {
  const { terminals } = await client.route<{
    terminals: Array<TerminalInfo & { exitStatus: { exitCode: number | null } | null }>;
  }>("terminal.list", {});
  return terminals;
}

/** The scrollback so far; live events with `seq <= seq` are already in it. */
export async function attachTerminal(
  client: RouteClient,
  terminalId: string,
): Promise<{ buffer: string; seq: number; exitStatus: { exitCode: number | null } | null }> {
  return client.route("terminal.attach", { terminalId });
}

export async function sendTerminalInput(client: RouteClient, terminalId: string, data: string): Promise<void> {
  await client.route("terminal.input", { terminalId, data });
}

export async function killTerminal(client: RouteClient, terminalId: string): Promise<void> {
  await client.route("terminal.kill", { terminalId });
}

/** Ctrl+C. */
export const INTERRUPT = "\u0003";
