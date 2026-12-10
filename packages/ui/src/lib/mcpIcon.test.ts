import { describe, expect, it } from "vitest";
import { pickMcpIcon } from "./mcpIcon";

const LIGHT = "data:image/png;base64,bGlnaHQ=";
const DARK = "data:image/png;base64,ZGFyaw==";
const PLAIN = "data:image/svg+xml;base64,cGxhaW4=";

describe("pickMcpIcon", () => {
  it("prefers the variant made for the current background", () => {
    expect(pickMcpIcon({ light: LIGHT, dark: DARK, default: PLAIN }, true)).toBe(DARK);
    expect(pickMcpIcon({ light: LIGHT, dark: DARK, default: PLAIN }, false)).toBe(LIGHT);
  });

  it("falls back to the unthemed icon, then the other theme", () => {
    expect(pickMcpIcon({ light: LIGHT, default: PLAIN }, true)).toBe(PLAIN);
    expect(pickMcpIcon({ light: LIGHT }, true)).toBe(LIGHT);
    expect(pickMcpIcon(undefined, true)).toBeUndefined();
  });

  it("never returns anything but an image data URI", () => {
    expect(pickMcpIcon({ default: "https://example.com/i.png" }, false)).toBeUndefined();
    expect(pickMcpIcon({ default: "javascript:alert(1)" }, false)).toBeUndefined();
  });
});
