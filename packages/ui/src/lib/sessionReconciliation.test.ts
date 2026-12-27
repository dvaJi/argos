import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionState } from "@argos/shared-contracts/connection";
import { SESSION_RECONCILE_POLL_MS, startSessionReconciliation } from "./sessionReconciliation";

type Listener = (state: Pick<ConnectionState, "connected">) => void;

function makeConnection() {
  const listeners = new Set<Listener>();
  return {
    subscribe: (listener: Listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: (connected: boolean) => {
      for (const listener of listeners) {
        listener({ connected });
      }
    },
  };
}

describe("startSessionReconciliation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("refetches only when the connection flips to connected", () => {
    const connection = makeConnection();
    const onReconnect = vi.fn();
    const stop = startSessionReconciliation({
      onReconnect,
      onReconcile: vi.fn(),
      subscribeConnection: connection.subscribe,
      isWindowVisible: () => true,
    });

    connection.emit(false);
    connection.emit(true);
    connection.emit(true);
    connection.emit(false);
    connection.emit(true);
    expect(onReconnect).toHaveBeenCalledTimes(2);

    stop();
    connection.emit(false);
    connection.emit(true);
    expect(onReconnect).toHaveBeenCalledTimes(2);
  });

  it("polls on the interval only while the window is visible", () => {
    const connection = makeConnection();
    const onReconcile = vi.fn();
    let visible = true;
    const stop = startSessionReconciliation({
      onReconnect: vi.fn(),
      onReconcile,
      subscribeConnection: connection.subscribe,
      isWindowVisible: () => visible,
    });

    vi.advanceTimersByTime(SESSION_RECONCILE_POLL_MS - 1);
    expect(onReconcile).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onReconcile).toHaveBeenCalledTimes(1);

    visible = false;
    vi.advanceTimersByTime(SESSION_RECONCILE_POLL_MS * 2);
    expect(onReconcile).toHaveBeenCalledTimes(1);

    visible = true;
    vi.advanceTimersByTime(SESSION_RECONCILE_POLL_MS);
    expect(onReconcile).toHaveBeenCalledTimes(2);

    stop();
    vi.advanceTimersByTime(SESSION_RECONCILE_POLL_MS);
    expect(onReconcile).toHaveBeenCalledTimes(2);
  });
});
