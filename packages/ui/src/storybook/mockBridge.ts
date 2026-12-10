import type { ArgosBridge } from "@argos/shared-contracts/bridge";
import { unsafeCoerce } from "@argos/shared/lib/coerce";

/** Per-route handlers a story can provide via `parameters.argos.routes`. */
export type MockRouteHandlers = Record<string, (input: unknown) => unknown>;

let routeHandlers: MockRouteHandlers = {};

/**
 * Stories never talk to a daemon. This stub stands in for `window.argos`
 * (the preload/WebSocket bridge every `*Client` reads), answering routes from
 * the current story's handlers and resolving everything else to `null` so a
 * component mounts without a backend. Unhandled routes are logged once so
 * it's obvious which ones a story should mock.
 */
const warnedRoutes = new Set<string>();
const mockBridge: ArgosBridge = {
  invoke: async (routeName, input) => {
    const handler = routeHandlers[routeName];
    if (handler) {
      return handler(input) as never;
    }
    if (!warnedRoutes.has(routeName)) {
      warnedRoutes.add(routeName);
      console.info(`[storybook] unmocked route "${routeName}" → null`);
    }
    return null as never;
  },
  on: () => () => {},
};

export const installMockBridge = () => {
  unsafeCoerce<{ argos: ArgosBridge }>(window).argos = mockBridge;
};

export const setMockRoutes = (handlers: MockRouteHandlers | undefined) => {
  routeHandlers = handlers ?? {};
};
