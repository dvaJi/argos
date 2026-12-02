import { beforeEach, describe, expect, it } from "vitest";
import { APPEARANCE_CACHE_KEY, readAppearanceCache, resolveIsDark, writeAppearanceCache } from "./appearanceCache";

describe("appearance cache", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("merges patches and ignores malformed values", () => {
    writeAppearanceCache({ themeMode: "dark", isDark: true });
    writeAppearanceCache({ fontSizeLevel: 3 });
    expect(readAppearanceCache()).toEqual({ themeMode: "dark", isDark: true, fontSizeLevel: 3 });

    localStorage.setItem(APPEARANCE_CACHE_KEY, JSON.stringify({ themeMode: "neon", fontSizeLevel: "big" }));
    expect(readAppearanceCache()).toEqual({});
    localStorage.setItem(APPEARANCE_CACHE_KEY, "{not json");
    expect(readAppearanceCache()).toEqual({});
  });

  it("resolves explicit modes regardless of what the daemon reports", () => {
    expect(resolveIsDark("dark", false)).toBe(true);
    expect(resolveIsDark("light", true)).toBe(false);
  });
});
