import { systemGetAnimationSettingsRoute } from "@argos/shared-contracts/routes";
import type { ArgosBridge } from "@argos/shared-contracts/bridge";
import { getArgosBridge } from "./core";

/** Desktop-only system routes. The web UI has no OS settings and does not serve them. */
export function createSystemClient(bridge: ArgosBridge = getArgosBridge()) {
  return {
    /**
     * Animation accessibility settings of the machine running the desktop app.
     * `prefersAnimatedImagesStartPaused` is macOS "Auto-play animated images"
     * turned off; always false on other platforms.
     */
    getAnimationSettings: () => bridge.invoke(systemGetAnimationSettingsRoute.name, {}),
  };
}
