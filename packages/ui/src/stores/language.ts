import { Store } from "@tanstack/store";
import { useSelector, shallow } from "@tanstack/react-store";

export const languageStore = new Store({
  language: "en-US",
  dir: "ltr" as "auto" | "rtl" | "ltr",
});

export function useLanguageStore() {
  return useSelector(languageStore, (s) => s, { compare: shallow });
}
