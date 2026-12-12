// Terminal key encoding for the extra-key row and sticky modifiers. Pure, so the page and the
// tests share it. Sequences follow xterm: https://invisible-island.net/xterm/ctlseqs/ctlseqs.html

export type Modifiers = { ctrl: boolean; alt: boolean; shift: boolean };

export const NO_MODIFIERS: Modifiers = { ctrl: false, alt: false, shift: false };

export type SpecialKey = "esc" | "tab" | "up" | "down" | "left" | "right" | "home" | "end" | "pageUp" | "pageDown";

const ESC = "\u001b";

/** xterm's modifier parameter: 1 + shift + 2·alt + 4·ctrl. */
function modifierParam(mods: Modifiers): number {
  return 1 + (mods.shift ? 1 : 0) + (mods.alt ? 2 : 0) + (mods.ctrl ? 4 : 0);
}

const hasModifier = (mods: Modifiers) => mods.ctrl || mods.alt || mods.shift;

const CURSOR_FINAL: Partial<Record<SpecialKey, string>> = {
  up: "A",
  down: "B",
  right: "C",
  left: "D",
  home: "H",
  end: "F",
};

/**
 * The bytes a special key sends. Arrows, Home and End use SS3 (`ESC O x`) when the program
 * turned on application cursor keys (vim, less, tmux), CSI otherwise.
 */
export function specialKeySequence(key: SpecialKey, mods: Modifiers, applicationCursor: boolean): string {
  if (key === "esc") {
    return mods.alt ? ESC + ESC : ESC;
  }
  if (key === "tab") {
    return mods.shift ? `${ESC}[Z` : mods.alt ? ESC + "\t" : "\t";
  }
  if (key === "pageUp" || key === "pageDown") {
    const code = key === "pageUp" ? 5 : 6;
    return hasModifier(mods) ? `${ESC}[${code};${modifierParam(mods)}~` : `${ESC}[${code}~`;
  }
  const final = CURSOR_FINAL[key] ?? "";
  if (hasModifier(mods)) {
    return `${ESC}[1;${modifierParam(mods)}${final}`;
  }
  return applicationCursor ? `${ESC}O${final}` : `${ESC}[${final}`;
}

/** Ctrl plus a printable character, as a terminal sends it; null when Ctrl has no meaning. */
export function ctrlCharacter(char: string): string | null {
  if (char.length !== 1) {
    return null;
  }
  const code = char.charCodeAt(0);
  if (char === " " || char === "@" || char === "2") {
    return "\u0000";
  }
  if (char === "?" || char === "8") {
    return "\u007f";
  }
  if (code >= 0x61 && code <= 0x7a) {
    return String.fromCharCode(code - 0x60);
  }
  // @ A–Z [ \ ] ^ _
  if (code >= 0x40 && code <= 0x5f) {
    return String.fromCharCode(code - 0x40);
  }
  const digits: Record<string, string> = { "3": ESC, "4": "\u001c", "5": "\u001d", "6": "\u001e", "7": "\u001f" };
  return digits[char] ?? null;
}

/**
 * Applies armed Ctrl/Alt to typed input (from the phone keyboard). Only a single typed
 * character takes Ctrl; Alt prefixes ESC. Anything else passes through unchanged.
 */
export function applyModifiers(data: string, mods: Modifiers): string {
  if (!mods.ctrl && !mods.alt) {
    return data;
  }
  let result = data;
  if (mods.ctrl) {
    const ctrl = ctrlCharacter(data);
    if (ctrl === null) {
      return data;
    }
    result = ctrl;
  }
  return mods.alt ? ESC + result : result;
}

/**
 * A sticky modifier key: one tap arms it for the next key, a second tap locks it until tapped
 * again. Returns the next state.
 */
export type ModifierState = "off" | "armed" | "locked";

export function tapModifier(state: ModifierState): ModifierState {
  return state === "off" ? "armed" : state === "armed" ? "locked" : "off";
}

/** The state after a key used the modifier: an armed modifier releases, a locked one stays. */
export function afterKey(state: ModifierState): ModifierState {
  return state === "armed" ? "off" : state;
}
