import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APPEARANCE_CACHE_KEY,
  readAppearanceCache,
  resolveIsDark,
  systemPrefersDark,
  writeAppearanceCache,
} from "./appearanceCache";

vi.mock("../../api/SettingsClient", () => ({ createSettingsClient: () => ({}) }));

const stubPrefersDark = (matches: boolean) => vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches }));

describe("appearance cache", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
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

  it("follows the browser's preference in system mode, not the daemon's", () => {
    stubPrefersDark(true);
    expect(systemPrefersDark()).toBe(true);
    expect(resolveIsDark("system", false)).toBe(true);
    expect(resolveIsDark("system")).toBe(true);

    stubPrefersDark(false);
    expect(systemPrefersDark()).toBe(false);
    expect(resolveIsDark("system", true)).toBe(false);
    expect(resolveIsDark("system")).toBe(false);
  });

  it("caches the font size whenever the shared setting changes", async () => {
    // oxlint-disable-next-line landmines/no-cold-import-in-test -- fresh store import isolates this test's settings state
    const { uiSettingsStore } = await import("#/stores/uiSettingsStore");

    uiSettingsStore.setState((s) => ({ ...s, fontSizeLevel: 4 }));
    expect(readAppearanceCache()).toEqual({ fontSizeLevel: 4 });

    uiSettingsStore.setState((s) => ({ ...s, fontSizeLevel: 0 }));
    expect(readAppearanceCache()).toEqual({ fontSizeLevel: 0 });

    // Unrelated changes keep the cached size.
    writeAppearanceCache({ themeMode: "dark" });
    uiSettingsStore.setState((s) => ({ ...s, loggingEnabled: !s.loggingEnabled }));
    expect(readAppearanceCache()).toEqual({ fontSizeLevel: 0, themeMode: "dark" });
  });
});
