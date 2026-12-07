import { describe, expect, test } from "bun:test";
import { applyOutput, base64ToBytes, decodeUtf8, EMPTY_TERMINAL, MAX_LINES } from "./terminal";

const encode = (text: string) => Buffer.from(text, "utf8").toString("base64");

describe("terminal output", () => {
  test("decodes base64 UTF-8, holding a split character for the next chunk", () => {
    const bytes = base64ToBytes(encode("héllo ✓"));
    expect(decodeUtf8(bytes).text).toBe("héllo ✓");
    const first = decodeUtf8(bytes.subarray(0, bytes.length - 1));
    expect(first.text).toBe("héllo ");
    expect(first.pending.length).toBe(2);
    const joined = new Uint8Array([...first.pending, ...bytes.subarray(bytes.length - 1)]);
    expect(decodeUtf8(joined).text).toBe("✓");
  });

  test("drops colors and splits lines", () => {
    const screen = applyOutput(EMPTY_TERMINAL, "\u001b[32mok\u001b[0m\r\nnext");
    expect(screen.lines).toEqual(["ok"]);
    expect(screen.partial).toBe("next");
  });

  test("a carriage return redraws the line, also across chunks", () => {
    let screen = applyOutput(EMPTY_TERMINAL, "progress 10%");
    screen = applyOutput(screen, "\r");
    screen = applyOutput(screen, "progress 99%\r\n$ ");
    expect(screen.lines).toEqual(["progress 99%"]);
    expect(screen.partial).toBe("$ ");
  });

  test("backspace and window titles", () => {
    const screen = applyOutput(EMPTY_TERMINAL, "\u001b]0;title\u0007lss\b");
    expect(screen.partial).toBe("ls");
  });

  test("clearing the screen keeps only what follows", () => {
    const screen = applyOutput({ lines: ["old"], partial: "x", atLineStart: false }, "a\n\u001b[2J\u001b[Hfresh");
    expect(screen).toEqual({ lines: [], partial: "fresh", atLineStart: false });
  });

  test("keeps at most MAX_LINES lines", () => {
    const screen = applyOutput(EMPTY_TERMINAL, "x\n".repeat(MAX_LINES + 5));
    expect(screen.lines.length).toBe(MAX_LINES);
  });
});
