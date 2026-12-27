import type { ConnectionState } from "@argos/shared-contracts/connection";
import { subscribeRuntimeConnectionState } from "#api/runtime";

/** How often a visible window reconciles the session list as a missed-event fallback. */
export const SESSION_RECONCILE_POLL_MS = 30_000;

export interface SessionReconciliationOptions {
  /** Called when the daemon connection flips from disconnected to connected. */
  onReconnect: () => void | Promise<void>;
  /** Lightweight list reconciliation run on the periodic visible-window fallback. */
  onReconcile: () => void | Promise<void>;
  subscribeConnection?: (listener: (state: Pick<ConnectionState, "connected">) => void) => () => void;
  isWindowVisible?: () => boolean;
  intervalMs?: number;
}

/**
 * Keeps the session list reconciled with daemon-side creations (triggers,
 * scheduled tasks, remote control) whose websocket event may have fired while
 * this renderer was disconnected or backgrounded.
 */
export function startSessionReconciliation(options: SessionReconciliationOptions): () => void {
  const subscribeConnection = options.subscribeConnection ?? subscribeRuntimeConnectionState;
  const isWindowVisible =
    options.isWindowVisible ?? (() => typeof document === "undefined" || document.visibilityState !== "hidden");

  let wasConnected = false;
  const unsubscribeConnection = subscribeConnection((state) => {
    if (state.connected && !wasConnected) {
      void options.onReconnect();
    }
    wasConnected = state.connected;
  });

  const timer = window.setInterval(() => {
    if (!isWindowVisible()) {
      return;
    }
    void options.onReconcile();
  }, options.intervalMs ?? SESSION_RECONCILE_POLL_MS);

  return () => {
    unsubscribeConnection();
    window.clearInterval(timer);
  };
}
