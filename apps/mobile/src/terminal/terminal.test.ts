import { describe, expect, test } from "bun:test";
import { Terminal } from "@xterm/xterm";
import { buildTerminalPage, renderModule } from "../../scripts/build-terminal-page";
import { InputGate } from "./inputGate";
import { InputQueue } from "./inputQueue";
import { afterKey, applyModifiers, ctrlCharacter, NO_MODIFIERS, specialKeySequence, tapModifier } from "./keys";
import { cellText, urlAt, wordBounds, wordColumns } from "./links";
import { TERMINAL_PAGE_HTML } from "./page.gen";
import { clampFontSize, parsePageMessage } from "./protocol";

const ctrl = { ...NO_MODIFIERS, ctrl: true };
const alt = { ...NO_MODIFIERS, alt: true };

describe("special keys", () => {
  test("arrows follow the program's cursor key mode", () => {
    expect(specialKeySequence("up", NO_MODIFIERS, false)).toBe("\u001b[A");
    expect(specialKeySequence("up", NO_MODIFIERS, true)).toBe("\u001bOA");
    expect(specialKeySequence("home", NO_MODIFIERS, true)).toBe("\u001bOH");
    expect(specialKeySequence("end", NO_MODIFIERS, false)).toBe("\u001b[F");
  });

  test("modifiers use xterm's parameter form", () => {
    expect(specialKeySequence("left", ctrl, true)).toBe("\u001b[1;5D");
    expect(specialKeySequence("right", { ctrl: true, alt: true, shift: false }, false)).toBe("\u001b[1;7C");
    expect(specialKeySequence("pageUp", NO_MODIFIERS, false)).toBe("\u001b[5~");
    expect(specialKeySequence("pageDown", ctrl, false)).toBe("\u001b[6;5~");
  });

  test("Esc and Tab", () => {
    expect(specialKeySequence("esc", NO_MODIFIERS, false)).toBe("\u001b");
    expect(specialKeySequence("tab", NO_MODIFIERS, false)).toBe("\t");
    expect(specialKeySequence("tab", { ...NO_MODIFIERS, shift: true }, false)).toBe("\u001b[Z");
  });
});

describe("Ctrl and Alt on typed keys", () => {
  test("Ctrl maps letters and symbols to control characters", () => {
    expect(ctrlCharacter("c")).toBe("\u0003");
    expect(ctrlCharacter("C")).toBe("\u0003");
    expect(ctrlCharacter("[")).toBe("\u001b");
    expect(ctrlCharacter(" ")).toBe("\u0000");
    expect(ctrlCharacter("?")).toBe("\u007f");
    expect(ctrlCharacter("é")).toBeNull();
    expect(ctrlCharacter("ab")).toBeNull();
  });

  test("applies to a single typed character and passes anything else through", () => {
    expect(applyModifiers("d", ctrl)).toBe("\u0004");
    expect(applyModifiers("b", alt)).toBe("\u001bb");
    expect(applyModifiers("x", { ctrl: true, alt: true, shift: false })).toBe("\u001b\u0018");
    expect(applyModifiers("hello", ctrl)).toBe("hello");
    expect(applyModifiers("x", NO_MODIFIERS)).toBe("x");
  });

  test("sticky modifiers: tap arms, second tap locks, third releases; a key releases an armed one", () => {
    expect(tapModifier("off")).toBe("armed");
    expect(tapModifier("armed")).toBe("locked");
    expect(tapModifier("locked")).toBe("off");
    expect(afterKey("armed")).toBe("off");
    expect(afterKey("locked")).toBe("locked");
  });
});

describe("links", () => {
  test("finds the URL under a column, without trailing punctuation", () => {
    const line = "see https://example.com/a?b=1. then";
    expect(urlAt(line, 4)).toBe("https://example.com/a?b=1");
    expect(urlAt(line, 28)).toBe("https://example.com/a?b=1");
    expect(urlAt(line, 29)).toBeNull();
    expect(urlAt(line, 0)).toBeNull();
    expect(urlAt("(http://x.test)", 5)).toBe("http://x.test");
  });

  test("finds the word under a long press", () => {
    const line = "PS> cat ./src/main.ts --verbose";
    expect(wordBounds(line, 10)).toEqual({ start: 8, end: 20 });
    expect(wordBounds(line, 0)).toEqual({ start: 0, end: 2 });
    expect(wordBounds(line, 30)).toEqual({ start: 22, end: 30 });
    expect(wordBounds(line, 3)).toEqual({ start: 3, end: 3 });
    expect(wordBounds(line, 50)).toEqual({ start: 50, end: 50 });
  });
});

/** A real xterm row holding `text` (no DOM needed until `open`). */
async function xtermLine(text: string) {
  const term = new Terminal({ cols: 60, rows: 4 });
  await new Promise<void>((resolve) => term.write(text, resolve));
  const line = term.buffer.active.getLine(0);
  if (!line) {
    throw new Error("xterm has no first row");
  }
  return line;
}

describe("columns and text after wide and combining characters", () => {
  test("a long press selects the word's columns", async () => {
    // 日本 takes columns 0-3, e + accent column 5, 😀 column 7 (xterm's default), the path columns 9-16.
    const line = await xtermLine("日本 e\u0301 😀 src/a.ts x");
    for (const column of [9, 12, 16]) {
      expect(wordColumns(line, column)).toEqual({ start: 9, end: 16 });
    }
    for (const column of [0, 1, 2, 3]) {
      expect(wordColumns(line, column)).toEqual({ start: 0, end: 3 });
    }
    expect(wordColumns(line, 5)).toEqual({ start: 5, end: 5 });
    expect(wordColumns(line, 7)).toEqual({ start: 7, end: 7 });
    expect(wordColumns(line, 8)).toEqual({ start: 8, end: 8 });
  });

  test("a tap finds the URL under it", async () => {
    const { text, indexes } = cellText(await xtermLine("日本語 http://x.test e\u0301"));
    const at = (column: number) => urlAt(text, indexes[column] ?? -1);
    expect(at(6)).toBeNull();
    expect(at(7)).toBe("http://x.test");
    expect(at(19)).toBe("http://x.test");
    expect(at(20)).toBeNull();
  });
});

describe("input gate", () => {
  function setup() {
    const term = new Terminal({ cols: 20, rows: 4 });
    const gate = new InputGate(term, () => undefined);
    const sent: Array<string> = [];
    term.onData((data) => {
      if (gate.isOpen) {
        sent.push(data);
      }
    });
    const parsed = () => new Promise<void>((resolve) => term.write("", resolve));
    return { term, gate, sent, parsed };
  }

  test("answers to replayed queries stay out; live ones go through", async () => {
    const { term, gate, sent, parsed } = setup();
    term.write("\u001b[6n");
    gate.set(true);
    term.write("ab\u001b[6n");
    expect(gate.isOpen).toBe(false);
    await parsed();
    expect(sent).toEqual(["\u001b[1;3R"]);
  });

  test("closing cancels an opening still waiting for output", async () => {
    const { term, gate, sent, parsed } = setup();
    gate.set(true);
    gate.set(false);
    term.write("\u001b[6n");
    await parsed();
    expect(gate.isOpen).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe("page messages", () => {
  test("parses valid messages and rejects malformed ones", () => {
    expect(parsePageMessage(String.raw`{"type":"input","data":"ls\r"}`)).toEqual({ type: "input", data: "ls\r" });
    expect(parsePageMessage('{"type":"ready","cols":80,"rows":24,"fontSize":12}')).toEqual({
      type: "ready",
      cols: 80,
      rows: 24,
      fontSize: 12,
    });
    expect(parsePageMessage('{"type":"resize","cols":"80","rows":24}')).toBeNull();
    expect(parsePageMessage('{"type":"input"}')).toBeNull();
    expect(parsePageMessage("not json")).toBeNull();
    expect(parsePageMessage('{"type":"other"}')).toBeNull();
  });

  test("font sizes stay in range", () => {
    expect(clampFontSize(2)).toBe(8);
    expect(clampFontSize(40)).toBe(24);
    expect(clampFontSize(13.6)).toBe(14);
  });
});

describe("input queue", () => {
  test("keeps one request in flight and sends keys typed meanwhile together, in order", async () => {
    const sent: Array<string> = [];
    let release: () => void = () => undefined;
    const queue = new InputQueue(
      (data) => {
        sent.push(data);
        return new Promise<void>((resolve) => (release = resolve));
      },
      () => undefined,
    );
    queue.write("l");
    queue.write("s");
    queue.write("\r");
    expect(sent).toEqual(["l"]);
    release();
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toEqual(["l", "s\r"]);
    release();
  });

  test("a failed send reports the error and drops keys that would arrive out of order", async () => {
    const errors: Array<unknown> = [];
    const sent: Array<string> = [];
    let fail: (error: Error) => void = () => undefined;
    const queue = new InputQueue(
      (data) => {
        sent.push(data);
        return new Promise<void>((_, reject) => (fail = reject));
      },
      (error) => errors.push(error),
    );
    queue.write("a");
    queue.write("b");
    fail(new Error("offline"));
    for (let index = 0; index < 5; index += 1) {
      await Promise.resolve();
    }
    expect(errors).toHaveLength(1);
    expect(sent).toEqual(["a"]);
  });
});

describe("generated page", () => {
  test("is up to date with terminal-page/ and the shared modules (run build:terminal-page)", async () => {
    const html = await buildTerminalPage();
    expect(renderModule(html)).toBe(renderModule(TERMINAL_PAGE_HTML));
  });
});
