import { useThemeStore } from "#/stores/theme";

/**
 * Shared `@pierre/diffs` base options (theme + themeType) driven by the app
 * theme store. Keeps DiffsCodePane / DiffsPatchPane / inline diff sections in
 * sync with light/dark mode and the Pierre theme pair.
 */
export function useDiffsBaseOptions() {
  const themeStore = useThemeStore();
  return {
    theme: {
      dark: "pierre-dark",
      light: "pierre-light",
    } as const,
    themeType: (themeStore.isDark ? "dark" : "light") as "dark" | "light",
  };
}

export const DIFF_FAILED_MESSAGE = "Couldn't load this diff. It may be too large to show.";
export const omittedFilesMessage = (count: number) =>
  count === 1
    ? "1 new file is not shown because the diff would be too large."
    : `${count} new files are not shown because the diff would be too large.`;
