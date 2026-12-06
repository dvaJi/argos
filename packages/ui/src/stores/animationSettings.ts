import { useEffect } from "react";
import { Store } from "@tanstack/store";
import { useSelector } from "@tanstack/react-store";
import { createSystemClient } from "../../api/SystemClient";

type AnimationSettingsState = {
  /** The OS asks for animated images to start paused (macOS "Auto-play animated images" off). */
  prefersAnimatedImagesStartPaused: boolean;
};

const animationSettingsStore = new Store<AnimationSettingsState>({
  prefersAnimatedImagesStartPaused: false,
});

let refreshInFlight: Promise<void> | null = null;

/**
 * Re-reads the OS setting into `animationSettingsStore`. Desktop only: the
 * web UI does not serve the route and keeps the default. Concurrent calls
 * share one request.
 */
function refreshAnimationSettings(): Promise<void> {
  if (typeof window === "undefined" || !window.argos) {
    return Promise.resolve();
  }
  refreshInFlight ??= createSystemClient()
    .getAnimationSettings()
    .then((settings) => {
      animationSettingsStore.setState(() => ({
        prefersAnimatedImagesStartPaused: settings.prefersAnimatedImagesStartPaused,
      }));
    })
    .catch(() => undefined)
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

let hookUsers = 0;

/**
 * Whether the OS asks for animated images to start paused. One subscription
 * per window, however many images are on screen: the setting is read once and
 * again whenever the window regains focus, so a change in System Settings
 * applies without a reload.
 */
export function usePrefersPausedAnimatedImages(): boolean {
  useEffect(() => {
    hookUsers += 1;
    if (hookUsers === 1) {
      void refreshAnimationSettings();
      window.addEventListener("focus", refreshAnimationSettings);
    }
    return () => {
      hookUsers -= 1;
      if (hookUsers === 0) {
        window.removeEventListener("focus", refreshAnimationSettings);
      }
    };
  }, []);
  return useSelector(animationSettingsStore, (state) => state.prefersAnimatedImagesStartPaused);
}
