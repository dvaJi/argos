// Messages between the terminal page (xterm.js in the WebView) and the Terminal screen.
// Both sides send JSON strings over the WebView bridge.

/** From the page to the screen. */
export type PageMessage =
  /** The page loaded and measured itself; output may be sent from now on. */
  | { type: "ready"; cols: number; rows: number; fontSize: number }
  /** The grid changed size (keyboard, rotation, zoom). */
  | { type: "resize"; cols: number; rows: number }
  /** Bytes for the shell, already encoded as terminal input. */
  | { type: "input"; data: string }
  | { type: "fontSize"; fontSize: number }
  | { type: "link"; url: string }
  | { type: "copy"; text: string }
  | { type: "pasteRequest" };

/** From the screen to the page. */
export type ScreenMessage =
  /** Base64 PTY output chunks, in order (batched about once a frame). */
  | { type: "output"; chunks: Array<string> }
  /** Clears the screen and scrollback before a replay. */
  | { type: "reset" }
  | { type: "paste"; text: string }
  | { type: "focus" }
  /**
   * Whether the shell can take input (the extra keys dim when it can't). Turning it on waits
   * until the page has parsed the output sent before it.
   */
  | { type: "enabled"; enabled: boolean };

export const MIN_FONT_SIZE = 8;
export const MAX_FONT_SIZE = 24;
export const DEFAULT_FONT_SIZE = 12;

export function clampFontSize(size: number): number {
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(size)));
}

/** Parses a page message, or null for anything malformed. */
export function parsePageMessage(raw: string): PageMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || typeof (value as { type?: unknown }).type !== "string") {
    return null;
  }
  const message = value as Record<string, unknown>;
  const isSize = (key: string) => typeof message[key] === "number" && Number.isFinite(message[key]);
  switch (message.type) {
    case "ready":
      return isSize("cols") && isSize("rows") && isSize("fontSize") ? (message as PageMessage) : null;
    case "resize":
      return isSize("cols") && isSize("rows") ? (message as PageMessage) : null;
    case "fontSize":
      return isSize("fontSize") ? (message as PageMessage) : null;
    case "input":
      return typeof message.data === "string" ? (message as PageMessage) : null;
    case "link":
      return typeof message.url === "string" ? (message as PageMessage) : null;
    case "copy":
      return typeof message.text === "string" ? (message as PageMessage) : null;
    case "pasteRequest":
      return { type: "pasteRequest" };
    default:
      return null;
  }
}
