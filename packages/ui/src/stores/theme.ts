import { Store } from "@tanstack/store";
import { useSelector } from "@tanstack/react-store";
import { createConfigClient } from "../../api/ConfigClient";
import { readAppearanceCache, resolveIsDark, writeAppearanceCache } from "#/lib/appearanceCache";

export type ThemeMode = "dark" | "light" | "system";

const configClient = createConfigClient();
let listenersRegistered = false;

function applyDarkClass(isDark: boolean) {
  if (isDark) {
    document.documentElement.classList.add("dark");
  } else {
    document.documentElement.classList.remove("dark");
  }
}

const cachedAppearance = readAppearanceCache();
const initialThemeMode: ThemeMode = cachedAppearance.themeMode ?? "system";

// Start from the last applied theme so a reload doesn't paint light first.
export const themeStore = new Store({
  isDark: resolveIsDark(initialThemeMode, cachedAppearance.isDark),
  themeMode: initialThemeMode,
});

function applyTheme(themeMode: ThemeMode, reportedIsDark?: boolean) {
  const isDark = resolveIsDark(themeMode, reportedIsDark);
  applyDarkClass(isDark);
  themeStore.setState((s) => ({ ...s, isDark, themeMode }));
  writeAppearanceCache({ themeMode, isDark });
}

const handleSystemThemeChange = (payload: { isDark: boolean }) => {
  if (themeStore.state.themeMode === "system") {
    applyDarkClass(payload.isDark);
    themeStore.setState((s) => ({ ...s, isDark: payload.isDark }));
    writeAppearanceCache({ isDark: payload.isDark });
  }
};

const handleUserThemeChange = (payload: { theme: ThemeMode }) => {
  if (themeStore.state.themeMode !== payload.theme) {
    applyTheme(payload.theme);
  }
};

const setupThemeListeners = () => {
  if (listenersRegistered) {
    return;
  }
  listenersRegistered = true;
  configClient.onSystemThemeChanged(handleSystemThemeChange);
  configClient.onThemeChanged(handleUserThemeChange);
  // A remote daemon never emits OS theme changes for this machine.
  try {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (event) => {
      handleSystemThemeChange({ isDark: event.matches });
    });
  } catch {
    // matchMedia unavailable (tests).
  }
};

export const initTheme = async () => {
  const { theme, isDark } = await configClient.getThemeState();
  applyTheme(((theme as ThemeMode) || "system") as ThemeMode, isDark);
  setupThemeListeners();
};

const setThemeMode = async (mode: ThemeMode) => {
  const isDarkMode = await configClient.setTheme(mode);
  applyTheme(mode, isDarkMode);
};

const cycleTheme = async () => {
  if (themeStore.state.themeMode === "light") {
    await setThemeMode("dark");
  } else if (themeStore.state.themeMode === "dark") {
    await setThemeMode("system");
  } else {
    await setThemeMode("light");
  }
};

const toggleDark = (isDark?: boolean) => {
  const next = isDark ?? !themeStore.state.isDark;
  applyDarkClass(next);
  themeStore.setState((s) => ({ ...s, isDark: next }));
};

export function useThemeStore() {
  const state = useSelector(themeStore);
  return {
    ...state,
    initTheme,
    setThemeMode,
    cycleTheme,
    toggleDark,
  };
}
