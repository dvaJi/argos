import type { ArgosBridge } from "@argos/shared-contracts/bridge";

export function getArgosBridge(): ArgosBridge {
  if (!window.argos) {
    throw new Error("window.argos is not available");
  }

  return window.argos;
}
