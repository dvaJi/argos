// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Per-thread sidebar state lives on the daemon (`thread_sidebar_state`). These
 * guard the load/merge, the write gate (never push state that was not loaded),
 * and the one-time migration from window localStorage.
 */

const config = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  getFails: false,
  setSetting: vi.fn<(key: string, value: unknown) => Promise<void>>(),
}));

vi.mock("#api/ConfigClient", () => ({
  createConfigClient: () => ({
    getSetting: async (key: string) => {
      if (config.getFails) {
        throw new Error("Invalid enum value");
      }
      return config.values.get(key);
    },
    setSetting: config.setSetting,
    onEntriesChanged: () => () => {},
  }),
}));
vi.mock("#api/SessionClient", () => ({ createSessionClient: () => ({}) }));
vi.mock("#/stores/ui/session", async () => {
  const { Store } = await import("@tanstack/store");
  return {
    sessionStore: new Store({ sessions: [], activeSessionId: null, hasLoadedInitialPage: false, hasMore: false }),
    onSessionUnarchived: () => () => {},
  };
});

async function importStore() {
  // oxlint-disable-next-line landmines/no-cold-import-in-test -- fresh store module state per test
  return await import("./threadSidebar");
}

describe("thread sidebar state on the daemon", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    localStorage.clear();
    config.values.clear();
    config.getFails = false;
    config.setSetting.mockReset();
    config.setSetting.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("loads overrides and snoozes saved on the daemon", async () => {
    config.values.set("thread_sidebar_state", {
      overrides: { v: 3, byId: { t1: { state: "active", at: 5 } } },
      snoozes: { v: 2, byId: { t2: { until: 99, at: 1 } } },
      returnedAt: { t3: 7 },
    });
    const { loadThreadSidebarState, threadSidebarStore } = await importStore();
    await loadThreadSidebarState();

    expect(threadSidebarStore.state).toMatchObject({
      threadStateLoaded: true,
      overrideById: { t1: { state: "active", at: 5 } },
      snoozeById: { t2: { until: 99, at: 1 } },
      returnedAtById: { t3: 7 },
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(config.setSetting).not.toHaveBeenCalled();
  });

  it("does not write anything before the daemon state has loaded", async () => {
    const { settleSession, threadSidebarStore } = await importStore();
    settleSession("t1");
    await vi.advanceTimersByTimeAsync(1000);

    expect(threadSidebarStore.state.overrideById.t1?.state).toBe("settled");
    expect(config.setSetting).not.toHaveBeenCalled();
  });

  it("merges changes made before the load and writes them back", async () => {
    config.values.set("thread_sidebar_state", {
      overrides: { v: 3, byId: { t1: { state: "active", at: 5 } } },
      snoozes: { v: 2, byId: {} },
      returnedAt: {},
    });
    const { loadThreadSidebarState, settleSession, threadSidebarStore } = await importStore();
    settleSession("t2");
    await loadThreadSidebarState();

    expect(Object.keys(threadSidebarStore.state.overrideById).sort()).toEqual(["t1", "t2"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(config.setSetting).toHaveBeenCalledTimes(1);
    const [key, value] = config.setSetting.mock.calls[0] ?? [];
    expect(key).toBe("thread_sidebar_state");
    expect(value).toMatchObject({ overrides: { v: 3, byId: { t1: {}, t2: { state: "settled" } } } });
  });

  it("debounces writes after load", async () => {
    config.values.set("thread_sidebar_state", {
      overrides: { v: 3, byId: {} },
      snoozes: { v: 2, byId: {} },
      returnedAt: {},
    });
    const { loadThreadSidebarState, settleSession, snoozeSession } = await importStore();
    await loadThreadSidebarState();
    settleSession("t1");
    snoozeSession("t2", Date.now() + 60_000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(config.setSetting).toHaveBeenCalledTimes(1);
  });

  it("migrates state older builds kept in localStorage once", async () => {
    localStorage.setItem(
      "argos:thread-sidebar:override",
      JSON.stringify({ v: 3, byId: { t1: { state: "active", at: 1 } } }),
    );
    localStorage.setItem("argos:thread-sidebar:returned-at", JSON.stringify({ t1: 2 }));
    const { loadThreadSidebarState, threadSidebarStore } = await importStore();
    await loadThreadSidebarState();

    expect(threadSidebarStore.state.overrideById).toEqual({ t1: { state: "active", at: 1 } });
    expect(localStorage.getItem("argos:thread-sidebar:override")).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(config.setSetting).toHaveBeenCalledWith(
      "thread_sidebar_state",
      expect.objectContaining({ returnedAt: { t1: 2 } }),
    );
  });

  it("keeps state in memory only when the daemon cannot load it (older daemon)", async () => {
    config.getFails = true;
    const { loadThreadSidebarState, settleSession, threadSidebarStore } = await importStore();
    await loadThreadSidebarState();
    settleSession("t1");
    await vi.advanceTimersByTimeAsync(1000);

    expect(threadSidebarStore.state.threadStateLoaded).toBe(false);
    expect(config.setSetting).not.toHaveBeenCalled();
  });
});
