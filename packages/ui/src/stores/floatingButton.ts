import { Store } from "@tanstack/store";
import { useSelector } from "@tanstack/react-store";
import { createConfigClient } from "../../api/ConfigClient";

interface FloatingButtonState {
  enabled: boolean;
}

const configClient = createConfigClient();

const floatingButtonStore = new Store<FloatingButtonState>({
  enabled: false,
});

export const setFloatingButtonEnabled = async (value: boolean) => {
  try {
    floatingButtonStore.setState((prev) => ({ ...prev, enabled: Boolean(value) }));
    await configClient.setFloatingButtonEnabled(value);
  } catch (error) {
    console.error("Failed to set floating button enabled status:", error);
    floatingButtonStore.setState((prev) => ({ ...prev, enabled: !value }));
  }
};

export function useFloatingButtonStore() {
  return useSelector(floatingButtonStore);
}
