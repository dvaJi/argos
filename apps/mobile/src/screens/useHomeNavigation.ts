import { useNavigation } from "nitro-ui-navigation";
import type { TabNavigationProp } from "nitro-ui-navigation";
import type { ScreenNavigation, Tabs } from "./routes";

/**
 * Navigation for a tab's screen: `stack` opens screens over the tab bar, `tab` sets this
 * tab's own options (its badge).
 */
export function useHomeNavigation<Name extends keyof Tabs>() {
  const tab = useNavigation<TabNavigationProp<Tabs, Name>>();
  const stack = tab.getParent<ScreenNavigation<"Home">>();
  if (!stack) {
    throw new Error("Tab screens must render inside the Home stack screen.");
  }
  return { tab, stack };
}
