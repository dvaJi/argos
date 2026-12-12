// The terminal page: xterm.js in the app's WebView. Runs in the browser, not in Hermes.
// Built into src/terminal/page.gen.ts by scripts/build-terminal-page.ts.
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { afterKey, applyModifiers, NO_MODIFIERS, specialKeySequence, tapModifier } from "../src/terminal/keys";
import type { ModifierState, SpecialKey } from "../src/terminal/keys";
import { InputGate } from "../src/terminal/inputGate";
import { cellText, urlAt, wordColumns } from "../src/terminal/links";
import { clampFontSize, DEFAULT_FONT_SIZE } from "../src/terminal/protocol";
import type { PageMessage, ScreenMessage } from "../src/terminal/protocol";

type Config = { fontSize?: number; background?: string; foreground?: string; accent?: string; muted?: string };

declare global {
  interface Window {
    ArgosBridge?: { postMessage(message: string): void };
    argosReceive?: (message: string) => void;
    ARGOS_TERMINAL_CONFIG?: Config;
  }
}

const config: Config = window.ARGOS_TERMINAL_CONFIG ?? {};
const send = (message: PageMessage) => window.ArgosBridge?.postMessage(JSON.stringify(message));

const term = new Terminal({
  fontFamily: '"Roboto Mono", "Droid Sans Mono", "Noto Sans Mono", monospace',
  fontSize: clampFontSize(config.fontSize ?? DEFAULT_FONT_SIZE),
  cursorBlink: true,
  scrollback: 5000,
  smoothScrollDuration: 0,
  // The scrollbar's width comes from here; 14px default is a lot on a phone.
  overviewRuler: { width: 4 },
  theme: {
    scrollbarSliderBackground: "#ffffff26",
    scrollbarSliderActiveBackground: "#ffffff40",
    background: config.background ?? "#111114",
    foreground: config.foreground ?? "#e4e4e7",
    cursor: config.accent ?? "#3b82f6",
    cursorAccent: config.background ?? "#111114",
    selectionBackground: "#3b82f666",
  },
});
const fit = new FitAddon();
term.loadAddon(fit);

const host = document.getElementById("terminal") as HTMLDivElement;
const bar = document.getElementById("keys") as HTMLDivElement;
term.open(host);

// ---- size -------------------------------------------------------------------------------

let ready = false;
/** The page has no size until the WebView is laid out; the grid isn't real before then. */
const MIN_GRID = 2;

function refit(): void {
  try {
    fit.fit();
  } catch {
    // Zero-size while the WebView lays out; the observer calls again.
  }
  if (!ready && host.clientHeight > 0 && term.cols >= MIN_GRID && term.rows >= MIN_GRID) {
    ready = true;
    send({ type: "ready", cols: term.cols, rows: term.rows, fontSize: term.options.fontSize ?? DEFAULT_FONT_SIZE });
  }
}
term.onResize(({ cols, rows }) => {
  if (ready) {
    send({ type: "resize", cols, rows });
  }
});
new ResizeObserver(() => refit()).observe(host);

// ---- input and sticky modifiers ----------------------------------------------------------

const modifiers: Record<"ctrl" | "alt", ModifierState> = { ctrl: "off", alt: "off" };
const gate = new InputGate(term, (open) => {
  bar.classList.toggle("disabled", !open);
  if (!open) {
    term.blur();
  }
});

function renderModifiers(): void {
  for (const name of ["ctrl", "alt"] as const) {
    const button = bar.querySelector<HTMLButtonElement>(`[data-mod="${name}"]`);
    if (button) {
      button.dataset.state = modifiers[name];
    }
  }
}

function activeModifiers() {
  return { ...NO_MODIFIERS, ctrl: modifiers.ctrl !== "off", alt: modifiers.alt !== "off" };
}

function releaseModifiers(): void {
  modifiers.ctrl = afterKey(modifiers.ctrl);
  modifiers.alt = afterKey(modifiers.alt);
  renderModifiers();
}

function input(data: string): void {
  if (gate.isOpen && data) {
    send({ type: "input", data });
  }
}

term.onData((data) => {
  // Answers to replayed queries come through here too: they must not use up an armed Ctrl.
  if (!gate.isOpen) {
    return;
  }
  const mods = activeModifiers();
  if (mods.ctrl || mods.alt) {
    input(applyModifiers(data, mods));
    releaseModifiers();
  } else {
    input(data);
  }
});

const SPECIAL: Record<string, SpecialKey> = {
  esc: "esc",
  tab: "tab",
  up: "up",
  down: "down",
  left: "left",
  right: "right",
  home: "home",
  end: "end",
  pgup: "pageUp",
  pgdn: "pageDown",
};

function pressKey(button: HTMLElement): void {
  const { key, mod, text, action } = button.dataset;
  if (mod === "ctrl" || mod === "alt") {
    modifiers[mod] = tapModifier(modifiers[mod]);
    renderModifiers();
    return;
  }
  if (action === "paste") {
    send({ type: "pasteRequest" });
    return;
  }
  if (action === "copy") {
    const selection = term.getSelection();
    if (selection) {
      send({ type: "copy", text: selection });
    }
    term.clearSelection();
    return;
  }
  if (action === "keyboard") {
    showKeyboard();
    return;
  }
  const mods = activeModifiers();
  if (key && SPECIAL[key]) {
    input(specialKeySequence(SPECIAL[key], mods, term.modes.applicationCursorKeysMode));
  } else if (text) {
    input(applyModifiers(text, mods));
  }
  releaseModifiers();
}

/**
 * Focuses the terminal and asks for the keyboard. Android doesn't reopen a keyboard the user
 * closed with Back while the field still has focus, so the field is blurred and refocused.
 */
function showKeyboard(): void {
  const field = term.textarea;
  if (field && document.activeElement === field) {
    field.blur();
    requestAnimationFrame(() => term.focus());
    return;
  }
  term.focus();
}

// mousedown's default would move focus to the button and close the keyboard.
bar.addEventListener("mousedown", (event) => event.preventDefault());
bar.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLElement>("button");
  if (button) {
    pressKey(button);
  }
});

function renderSelection(): void {
  bar.classList.toggle("selecting", term.hasSelection());
}
term.onSelectionChange(renderSelection);

// ---- touch: scroll, tap, long-press select, pinch zoom ----------------------------------

const screen = () => host.querySelector<HTMLElement>(".xterm-screen") ?? host;

function cellSize(): { width: number; height: number } {
  const rect = screen().getBoundingClientRect();
  return { width: rect.width / term.cols, height: rect.height / term.rows };
}

/** The buffer cell under a point: column, and absolute row (scrollback included). */
function cellAt(x: number, y: number): { col: number; row: number } {
  const rect = screen().getBoundingClientRect();
  const { width, height } = cellSize();
  const col = Math.min(term.cols - 1, Math.max(0, Math.floor((x - rect.left) / width)));
  const viewRow = Math.min(term.rows - 1, Math.max(0, Math.floor((y - rect.top) / height)));
  return { col, row: term.buffer.active.viewportY + viewRow };
}

function linkAt(col: number, row: number): string | null {
  const buffer = term.buffer.active;
  let start = row;
  while (start > 0 && buffer.getLine(start)?.isWrapped) {
    start -= 1;
  }
  let text = "";
  let offset = 0;
  for (let index = start; ; index += 1) {
    const line = buffer.getLine(index);
    if (!line || (index > start && !line.isWrapped)) {
      break;
    }
    const cells = cellText(line);
    if (index === row) {
      offset = text.length + (cells.indexes[col] ?? col);
    }
    text += cells.text;
  }
  return urlAt(text, offset);
}

function dispatchMouse(type: "mousedown" | "mouseup", x: number, y: number): void {
  screen().dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true }));
}

let scrollRemainder = 0;
function scrollBy(pixels: number, x: number, y: number): void {
  const { height } = cellSize();
  scrollRemainder += pixels;
  const lines = Math.trunc(scrollRemainder / height);
  if (lines === 0) {
    return;
  }
  scrollRemainder -= lines * height;
  if (term.buffer.active.type === "normal") {
    term.scrollLines(-lines);
  } else if (term.modes.mouseTrackingMode !== "none") {
    screen().dispatchEvent(
      new WheelEvent("wheel", { clientX: x, clientY: y, deltaY: -lines * height, deltaMode: 0, bubbles: true }),
    );
  } else {
    // Full-screen programs without mouse support (less, man): arrows move the view.
    const key = lines > 0 ? "up" : "down";
    input(specialKeySequence(key, NO_MODIFIERS, term.modes.applicationCursorKeysMode).repeat(Math.abs(lines)));
  }
}

type Gesture =
  | { kind: "pending"; x: number; y: number; time: number; timer: number }
  | { kind: "scroll"; lastY: number; lastTime: number; velocity: number; x: number }
  | { kind: "select"; row: number; start: number; end: number }
  | { kind: "pinch"; distance: number; fontSize: number }
  | { kind: "none" };

let gesture: Gesture = { kind: "none" };
let fling = 0;
const LONG_PRESS_MS = 450;
const TAP_SLOP = 10;

const distance = (touches: TouchList) => {
  const [a, b] = [touches[0], touches[1]];
  return a && b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0;
};

/** The word under the cell: a long press selects it, and dragging extends from it. */
function wordAt(cell: { col: number; row: number }): { row: number; start: number; end: number } {
  const line = term.buffer.active.getLine(cell.row);
  return { row: cell.row, ...(line ? wordColumns(line, cell.col) : { start: cell.col, end: cell.col }) };
}

function select(word: { row: number; start: number; end: number }, x: number, y: number): void {
  const head = cellAt(x, y);
  const before = head.row < word.row || (head.row === word.row && head.col < word.start);
  const from = before ? head : { col: word.start, row: word.row };
  const to =
    !before && (head.row > word.row || (head.row === word.row && head.col > word.end))
      ? head
      : { col: word.end, row: word.row };
  term.select(from.col, from.row, (to.row - from.row) * term.cols + (to.col - from.col) + 1);
}

function cancelPending(): void {
  if (gesture.kind === "pending") {
    clearTimeout(gesture.timer);
  }
}

host.addEventListener(
  "touchstart",
  (event) => {
    cancelAnimationFrame(fling);
    cancelPending();
    if (event.touches.length === 2) {
      gesture = {
        kind: "pinch",
        distance: distance(event.touches),
        fontSize: term.options.fontSize ?? DEFAULT_FONT_SIZE,
      };
      event.preventDefault();
      return;
    }
    const touch = event.touches[0];
    if (!touch) {
      return;
    }
    const { clientX: x, clientY: y } = touch;
    const timer = window.setTimeout(() => {
      // Long press: select the word under the finger; dragging extends it.
      const word = wordAt(cellAt(x, y));
      gesture = { kind: "select", ...word };
      select(word, x, y);
    }, LONG_PRESS_MS);
    gesture = { kind: "pending", x, y, time: Date.now(), timer };
    event.preventDefault();
  },
  { passive: false },
);

host.addEventListener(
  "touchmove",
  (event) => {
    event.preventDefault();
    const touch = event.touches[0];
    if (!touch) {
      return;
    }
    if (gesture.kind === "pinch") {
      const ratio = distance(event.touches) / (gesture.distance || 1);
      const size = clampFontSize(gesture.fontSize * ratio);
      if (size !== term.options.fontSize) {
        term.options.fontSize = size;
        refit();
      }
      return;
    }
    if (gesture.kind === "pending") {
      if (Math.hypot(touch.clientX - gesture.x, touch.clientY - gesture.y) < TAP_SLOP) {
        return;
      }
      clearTimeout(gesture.timer);
      gesture = { kind: "scroll", lastY: gesture.y, lastTime: Date.now(), velocity: 0, x: gesture.x };
    }
    if (gesture.kind === "scroll") {
      const now = Date.now();
      const dy = touch.clientY - gesture.lastY;
      gesture.velocity = dy / Math.max(1, now - gesture.lastTime);
      gesture.lastY = touch.clientY;
      gesture.lastTime = now;
      scrollBy(dy, gesture.x, touch.clientY);
    } else if (gesture.kind === "select") {
      select(gesture, touch.clientX, touch.clientY);
    }
  },
  { passive: false },
);

host.addEventListener("touchend", (event) => {
  const ended = gesture;
  if (event.touches.length > 0) {
    return;
  }
  gesture = { kind: "none" };
  if (ended.kind === "pending") {
    clearTimeout(ended.timer);
    if (term.hasSelection()) {
      term.clearSelection();
      return;
    }
    const cell = cellAt(ended.x, ended.y);
    const url = linkAt(cell.col, cell.row);
    if (url) {
      send({ type: "link", url });
      return;
    }
    if (term.modes.mouseTrackingMode !== "none") {
      dispatchMouse("mousedown", ended.x, ended.y);
      dispatchMouse("mouseup", ended.x, ended.y);
    }
    showKeyboard();
  } else if (ended.kind === "scroll" && Math.abs(ended.velocity) > 0.3) {
    // Fling: keep scrolling, slowing down each frame.
    let velocity = ended.velocity * 16;
    const step = () => {
      velocity *= 0.92;
      if (Math.abs(velocity) < 0.5) {
        return;
      }
      scrollBy(velocity, ended.x, ended.lastY);
      fling = requestAnimationFrame(step);
    };
    fling = requestAnimationFrame(step);
  } else if (ended.kind === "pinch") {
    send({ type: "fontSize", fontSize: term.options.fontSize ?? DEFAULT_FONT_SIZE });
  }
});

// ---- messages from the screen ------------------------------------------------------------

function base64ToBytes(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

window.argosReceive = (raw: string) => {
  let message: ScreenMessage;
  try {
    message = JSON.parse(raw) as ScreenMessage;
  } catch {
    return;
  }
  switch (message.type) {
    case "output":
      for (const chunk of message.chunks) {
        term.write(base64ToBytes(chunk));
      }
      break;
    case "reset":
      term.reset();
      break;
    case "paste":
      if (gate.isOpen) {
        term.paste(message.text);
      }
      term.focus();
      break;
    case "focus":
      term.focus();
      break;
    case "enabled":
      gate.set(message.enabled);
      break;
  }
};

refit();
