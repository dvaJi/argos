/**
 * Last applied theme and font size, kept in the window so a reload (machine
 * switch, update) paints with them instead of flashing the defaults until the
 * daemon answers. `index.html` reads the same key before the first paint.
 */
export const APPEARANCE_CACHE_KEY = "argos:appearance";

export type ThemeModeValue = "dark" | "light" | "system";

export interface CachedAppearance {
  themeMode: ThemeModeValue;
  isDark: boolean;
  fontSizeLevel: number;
}

export function readAppearanceCache(): Partial<CachedAppearance> {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(APPEARANCE_CACHE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as Partial<CachedAppearance>;
    const result: Partial<CachedAppearance> = {};
    if (parsed.themeMode === "dark" || parsed.themeMode === "light" || parsed.themeMode === "system") {
      result.themeMode = parsed.themeMode;
    }
    if (typeof parsed.isDark === "boolean") {
      result.isDark = parsed.isDark;
    }
    if (typeof parsed.fontSizeLevel === "number") {
      result.fontSizeLevel = parsed.fontSizeLevel;
    }
    return result;
  } catch {
    return {};
  }
}

export function writeAppearanceCache(patch: Partial<CachedAppearance>): void {
  try {
    if (typeof localStorage === "undefined") {
      return;
    }
    localStorage.setItem(APPEARANCE_CACHE_KEY, JSON.stringify({ ...readAppearanceCache(), ...patch }));
  } catch {
    // Storage unavailable (private mode, quota): the next load just uses defaults.
  }
}

export function systemPrefersDark(): boolean {
  try {
    return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

/**
 * "system" means the OS of the machine showing the UI. A remote daemon can't
 * see that OS, so resolve it here rather than trusting the daemon's `isDark`.
 */
export function resolveIsDark(themeMode: ThemeModeValue, reportedIsDark?: boolean): boolean {
  if (themeMode === "dark") {
    return true;
  }
  if (themeMode === "light") {
    return false;
  }
  return typeof window !== "undefined" ? systemPrefersDark() : Boolean(reportedIsDark);
}
