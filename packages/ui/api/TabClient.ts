import type { ArgosBridge } from "@argos/shared-contracts/bridge";
import {
  tabCaptureCurrentAreaRoute,
  tabNotifyRendererActivatedRoute,
  tabNotifyRendererReadyRoute,
} from "@argos/shared-contracts/routes";
import { getArgosBridge } from "./core";

export function createTabClient(bridge: ArgosBridge = getArgosBridge()) {
  async function notifyRendererReady() {
    return await bridge.invoke(tabNotifyRendererReadyRoute.name, {});
  }

  async function notifyRendererActivated(sessionId: string) {
    return await bridge.invoke(tabNotifyRendererActivatedRoute.name, { sessionId });
  }

  async function captureCurrentArea(rect: { x: number; y: number; width: number; height: number }) {
    const result = await bridge.invoke(tabCaptureCurrentAreaRoute.name, { rect });
    return result.imageData;
  }

  return {
    notifyRendererReady,
    notifyRendererActivated,
    captureCurrentArea,
  };
}
