// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Per-thread sidebar state lives on the daemon (`thread_sidebar_state`). These
 * guard the load/merge, the write gate (never push state that was not loaded),
 * per-thread merging with other windows, and the localStorage migration.
 */

const daemon = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  getFails: false,
  setFails: false,
  sets: [] as Array<{ key: string; value: any }>,
}));

vi.mock("#api/ConfigClient", () => ({
  createConfigClient: () => ({
    getSetting: async (key: string) => {
      if (daemon.getFails) {
        throw new Error("Invalid enum value");
      }
      return structuredClone(daemon.values.get(key));
    },
    setSetting: async (key: string, value: unknown) => {
      if (daemon.setFails) {
        throw new Error("offline");
      }
      daemon.sets.push({ key, value: structuredClone(value) });
      daemon.values.set(key, structuredClone(value));
    },
    onEntriesChanged: () => () => {},
  }),
}));
vi.mock("#api/SessionClient", () => ({ createSessionClient: () => ({}) }));

const emptyState = () => ({ overrides: { v: 3, byId: {} }, snoozes: { v: 2, byId: {} }, returnedAt: {} });

async function importStore() {
  // oxlint-disable-next-line landmines/no-cold-import-in-test -- fresh store module state per test
  const store = await import("./threadSidebar");
  // oxlint-disable-next-line landmines/no-cold-import-in-test -- same module instance as the store under test
  const { sessionStore } = await import("#/stores/ui/session");
  return { ...store, sessionStore };
}

describe("thread sidebar state on the daemon", () => {
  beforeEach(() => {
    vi.resetModules();
    // A fresh session store per test: store instances from earlier tests stay subscribed to a shared one.
    vi.doMock("#/stores/ui/session", async () => {
      const { Store } = await import("@tanstack/store");
      return {
        sessionStore: new Store({
          sessions: [] as Array<{ id: string; status: string; updatedAt: number }>,
          activeSessionId: null,
          hasLoadedInitialPage: false,
          hasMore: false,
        }),
        onSessionUnarchived: () => () => {},
      };
    });
    vi.useFakeTimers();
    localStorage.clear();
    daemon.values.clear();
    daemon.getFails = false;
    daemon.setFails = false;
    daemon.sets = [];
  });

  afterEach(() => {
    // Debounce timers of this test's module instance must not fire in the next test.
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("loads overrides and snoozes saved on the daemon without writing them back", async () => {
    daemon.values.set("thread_sidebar_state", {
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
    expect(daemon.sets).toEqual([]);
  });

  it("does not write anything before the daemon state has loaded", async () => {
    const { settleSession, threadSidebarStore } = await importStore();
    settleSession("t1");
    await vi.advanceTimersByTimeAsync(1000);

    expect(threadSidebarStore.state.overrideById.t1?.state).toBe("settled");
    expect(daemon.sets).toEqual([]);
  });

  it("keeps changes made before the load and writes them back once, debounced", async () => {
    daemon.values.set("thread_sidebar_state", {
      ...emptyState(),
      overrides: { v: 3, byId: { t1: { state: "active", at: 5 } } },
    });
    const { loadThreadSidebarState, settleSession, snoozeSession, threadSidebarStore } = await importStore();
    settleSession("t2");
    await loadThreadSidebarState();
    snoozeSession("t3", Date.now() + 60_000);

    expect(Object.keys(threadSidebarStore.state.overrideById).sort()).toEqual(["t1", "t2"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(daemon.sets).toHaveLength(1);
    expect(daemon.sets[0]?.value).toMatchObject({
      overrides: { byId: { t1: { state: "active" }, t2: { state: "settled" } } },
      snoozes: { byId: { t3: {} } },
    });
  });

  it("does not erase changes another window saved meanwhile", async () => {
    daemon.values.set("thread_sidebar_state", emptyState());
    const { loadThreadSidebarState, settleSession, unsnoozeSession, threadSidebarStore } = await importStore();
    await loadThreadSidebarState();

    // Another window snoozes t2 and un-settles t3 while this window settles t1.
    daemon.values.set("thread_sidebar_state", {
      overrides: { v: 3, byId: { t3: { state: "active", at: 9 } } },
      snoozes: { v: 2, byId: { t2: { until: 999, at: 9 } } },
      returnedAt: {},
    });
    settleSession("t1");
    unsnoozeSession("not-snoozed");
    await vi.advanceTimersByTimeAsync(1000);

    expect(daemon.sets).toHaveLength(1);
    const saved = daemon.sets[0]?.value;
    expect(Object.keys(saved.overrides.byId).sort()).toEqual(["t1", "t3"]);
    expect(saved.snoozes.byId).toHaveProperty("t2");
    expect(threadSidebarStore.state.snoozeById).toHaveProperty("t2");
  });

  it("does not replace saved return times with startup defaults", async () => {
    daemon.values.set("thread_sidebar_state", { ...emptyState(), returnedAt: { t1: 100 } });
    const { loadThreadSidebarState, sessionStore, threadSidebarStore } = await importStore();
    // Sessions arrive before the thread state: updatedAt is newer than the saved return time.
    sessionStore.setState((prev: any) => ({ ...prev, sessions: [{ id: "t1", status: "none", updatedAt: 500 }] }));
    expect(threadSidebarStore.state.returnedAtById).toEqual({});

    await loadThreadSidebarState();
    await vi.advanceTimersByTimeAsync(1000);

    expect(threadSidebarStore.state.returnedAtById).toEqual({ t1: 100 });
    expect(daemon.sets).toEqual([]);
  });

  it("migrates localStorage state and clears it only after the daemon saved it", async () => {
    localStorage.setItem(
      "argos:thread-sidebar:override",
      JSON.stringify({ v: 3, byId: { t1: { state: "active", at: 1 } } }),
    );
    localStorage.setItem("argos:thread-sidebar:returned-at", JSON.stringify({ t1: 2 }));
    daemon.setFails = true;
    const { loadThreadSidebarState, settleSession, threadSidebarStore } = await importStore();
    await loadThreadSidebarState();

    expect(threadSidebarStore.state.overrideById).toEqual({ t1: { state: "active", at: 1 } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(localStorage.getItem("argos:thread-sidebar:override")).not.toBeNull();

    daemon.setFails = false;
    settleSession("t2");
    await vi.advanceTimersByTimeAsync(1000);
    expect(daemon.sets.at(-1)?.value).toMatchObject({
      overrides: { byId: { t1: { state: "active" }, t2: { state: "settled" } } },
      returnedAt: { t1: 2 },
    });
    expect(localStorage.getItem("argos:thread-sidebar:override")).toBeNull();
    expect(localStorage.getItem("argos:thread-sidebar:returned-at")).toBeNull();
  });

  it("flushes pending changes immediately (before a machine switch)", async () => {
    daemon.values.set("thread_sidebar_state", emptyState());
    const { flushThreadSidebarState, loadThreadSidebarState, settleSession } = await importStore();
    await loadThreadSidebarState();
    settleSession("t1");

    await flushThreadSidebarState();
    expect(daemon.sets).toHaveLength(1);
    expect(daemon.sets[0]?.value.overrides.byId).toHaveProperty("t1");
  });

  it("keeps state in memory only when the daemon cannot load it (older daemon)", async () => {
    daemon.getFails = true;
    const { loadThreadSidebarState, settleSession, threadSidebarStore } = await importStore();
    await loadThreadSidebarState();
    settleSession("t1");
    await vi.advanceTimersByTimeAsync(1000);

    expect(threadSidebarStore.state.threadStateLoaded).toBe(false);
    expect(daemon.sets).toEqual([]);
  });
});
