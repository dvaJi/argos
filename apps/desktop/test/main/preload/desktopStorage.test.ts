// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  snapshot: {} as unknown,
  sendSyncThrows: false,
  ipcListeners: new Map<string, (event: unknown, payload: unknown) => void>(),
  sent: [] as Array<Array<unknown>>,
  seeds: [] as Array<unknown>,
}));

vi.mock("electron", () => ({
  ipcRenderer: {
    sendSync: vi.fn((_channel: string, seed: unknown) => {
      if (state.sendSyncThrows) throw new Error("no handler");
      state.seeds.push(seed);
      return state.snapshot;
    }),
    send: vi.fn((...args: Array<unknown>) => state.sent.push(args)),
    on: vi.fn((channel: string, listener: (event: unknown, payload: unknown) => void) =>
      state.ipcListeners.set(channel, listener),
    ),
  },
}));

async function create() {
  const { createDesktopStorage } = await import("../../../src/preload/desktopStorage");
  return createDesktopStorage();
}

describe("preload desktop storage", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    state.snapshot = {};
    state.sendSyncThrows = false;
    state.ipcListeners.clear();
    state.sent = [];
    state.seeds = [];
  });

  it("serves reads from the disk snapshot and sends writes to main", async () => {
    state.snapshot = { "argos-workspace-config": '{"x":1}' };
    const storage = await create();

    expect(storage?.getItem("argos-workspace-config")).toBe('{"x":1}');
    storage?.setItem("workspace-nav-width", "240");
    storage?.setItem("workspace-nav-width", "240");
    storage?.removeItem("workspace-nav-width");
    storage?.removeItem("missing");

    expect(storage?.getItem("workspace-nav-width")).toBeNull();
    expect(state.sent).toEqual([
      ["desktop-state:set", "workspace-nav-width", "240"],
      ["desktop-state:set", "workspace-nav-width", null],
    ]);
  });

  it("seeds persisted keys from this origin's localStorage, then removes them", async () => {
    localStorage.setItem("argos-workspace-config", '{"old":true}');
    localStorage.setItem("unrelated", "keep");
    await create();

    expect(state.seeds).toEqual([{ "argos-workspace-config": '{"old":true}' }]);
    expect(localStorage.getItem("argos-workspace-config")).toBeNull();
    expect(localStorage.getItem("unrelated")).toBe("keep");
  });

  it("applies changes from other windows and notifies subscribers", async () => {
    const storage = await create();
    const keys: Array<string> = [];
    const unsubscribe = storage?.subscribe((key) => keys.push(key));
    const changed = state.ipcListeners.get("desktop-state:changed");

    changed?.({}, { key: "argos:appearance", value: '{"isDark":true}' });
    expect(storage?.getItem("argos:appearance")).toBe('{"isDark":true}');
    changed?.({}, { key: "argos:appearance", value: null });
    expect(storage?.getItem("argos:appearance")).toBeNull();
    changed?.({}, { key: 5, value: "x" });
    unsubscribe?.();
    changed?.({}, { key: "argos:appearance", value: "{}" });

    expect(keys).toEqual(["argos:appearance", "argos:appearance"]);
  });

  it("falls back (returns null) and keeps localStorage when main cannot load the store", async () => {
    localStorage.setItem("argos-workspace-config", '{"old":true}');
    state.snapshot = null;
    expect(await create()).toBeNull();
    state.sendSyncThrows = true;
    vi.resetModules();
    expect(await create()).toBeNull();
    expect(localStorage.getItem("argos-workspace-config")).toBe('{"old":true}');
  });
});
