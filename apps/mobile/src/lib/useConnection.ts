import { useEffect, useState, useSyncExternalStore } from "react";
import type { ArgosClient } from "./argos";
import type { ConnectionInfo } from "./connection";

/** The client's connection state, re-rendering on every change. */
export function useConnection(client: ArgosClient): ConnectionInfo {
  return useSyncExternalStore(client.subscribeInfo, client.getInfo);
}

/** The current time, refreshed every `intervalMs` while `active` (for countdowns and "5s ago"). */
export function useNow(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}
