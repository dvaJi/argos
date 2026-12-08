import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const STATE_FILE = "C:/argos-test/desktop-state.json";

const state = vi.hoisted(() => ({
  listeners: new Map<string, (...args: any[]) => any>(),
  appListeners: new Map<string, () => void>(),
  files: new Map<string, string>(),
  credentials: [] as Array<{ credentialRef: string; remoteUrl: string }>,
  contents: [] as Array<{ send: ReturnType<typeof vi.fn>; isDestroyed: () => boolean }>,
}));

vi.mock("electron", () => ({
  app: {
    getPath: vi.fn(() => "C:/argos-test"),
    on: vi.fn((event: string, listener: () => void) => state.appListeners.set(event, listener)),
    removeListener: vi.fn((event: string) => state.appListeners.delete(event)),
  },
  ipcMain: {
    removeAllListeners: vi.fn((channel: string) => state.listeners.delete(channel)),
    on: vi.fn((channel: string, listener: (...args: any[]) => any) => state.listeners.set(channel, listener)),
  },
  webContents: { getAllWebContents: vi.fn(() => state.contents) },
}));

vi.mock("node:fs", () => ({
  existsSync: vi.fn((path: string) => state.files.has(path)),
  readFileSync: vi.fn((path: string) => state.files.get(path) ?? ""),
  writeFileSync: vi.fn((path: string, value: string) => state.files.set(path, value)),
  renameSync: vi.fn((source: string, destination: string) => {
    const value = state.files.get(source);
    if (value !== undefined) state.files.set(destination, value);
    state.files.delete(source);
  }),
  rmSync: vi.fn((path: string) => state.files.delete(path)),
}));

vi.mock("#/routes/daemonPortHandler", () => ({
  listStoredMachineCredentials: vi.fn(() => state.credentials),
}));

function load(seed: Record<string, string> = {}, sender: unknown = {}): Record<string, string> | null {
  const event = { sender, returnValue: undefined as unknown };
  state.listeners.get("desktop-state:load")?.(event, seed);
  return event.returnValue as Record<string, string> | null;
}

function set(key: string, value: string | null, sender: unknown = {}): void {
  state.listeners.get("desktop-state:set")?.({ sender }, key, value);
}

function savedValues(): Record<string, string> {
  return JSON.parse(state.files.get(STATE_FILE) ?? "{}").values ?? {};
}

const machineList = (ids: Array<string>) =>
  JSON.stringify({
    schemaVersion: 2,
    activeWorkspaceId: "local",
    workspaces: ids.map((id) =>
      id === "local"
        ? { id, name: "This computer", mode: "local", remoteUrl: "", createdAt: 0 }
        : { id, name: id, mode: "remote", remoteUrl: `http://${id}:9527`, createdAt: 1, credentialRef: `ref-${id}` },
    ),
  });

describe("desktop state store", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    state.listeners.clear();
    state.appListeners.clear();
    state.files.clear();
    state.credentials = [];
    state.contents = [];
    const { registerDesktopStateHandler } = await import("#/routes/desktopStateHandler");
    registerDesktopStateHandler();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("survives a restart: values written in one launch are loaded in the next", async () => {
    expect(load()).toEqual({});
    set("argos-workspace-config", machineList(["local", "mini"]));
    vi.advanceTimersByTime(250);
    expect(savedValues()["argos-workspace-config"]).toContain("mini");

    // Next launch: fresh module state, new (empty) origin localStorage.
    vi.resetModules();
    const { registerDesktopStateHandler } = await import("#/routes/desktopStateHandler");
    registerDesktopStateHandler();
    expect(load()).toMatchObject({ "argos-workspace-config": expect.stringContaining("mini") });
  });

  it("seeds missing keys from localStorage once, and disk always wins", () => {
    state.files.set(
      STATE_FILE,
      JSON.stringify({ version: 1, localStorageMigrated: false, values: { "chat-sidepanel-width": "600" } }),
    );
    const snapshot = load({
      "chat-sidepanel-width": "300",
      "composer-model-favorites:v1": '["p:m"]',
      "not-a-persisted-key": "x",
    });
    expect(snapshot).toEqual({ "chat-sidepanel-width": "600", "composer-model-favorites:v1": '["p:m"]' });

    // A second window's (stale) localStorage is ignored once migrated.
    expect(load({ "workspace-nav-width": "250" })).not.toHaveProperty("workspace-nav-width");
    expect(JSON.parse(state.files.get(STATE_FILE) ?? "{}").localStorageMigrated).toBe(true);
  });

  it("restores a machine whose list entry was lost but whose credential survived", () => {
    state.files.set(
      STATE_FILE,
      JSON.stringify({
        version: 1,
        localStorageMigrated: true,
        values: { "argos-workspace-config": machineList(["local"]) },
      }),
    );
    state.credentials = [
      { credentialRef: "machine-1", remoteUrl: "http://mini-pc:9527" },
      { credentialRef: "machine-2", remoteUrl: "http://mini-pc:9527" },
    ];

    const config = JSON.parse(load()?.["argos-workspace-config"] ?? "{}");
    expect(config.workspaces).toHaveLength(2);
    expect(config.workspaces[1]).toMatchObject({ name: "mini-pc", credentialRef: "machine-2", trustState: "paired" });
    expect(savedValues()["argos-workspace-config"]).toContain("machine-2");

    // Only once per launch: later windows don't add it again.
    expect(JSON.parse(load()?.["argos-workspace-config"] ?? "{}").workspaces).toHaveLength(2);
  });

  it.each([
    ["removed", (config: any) => config.workspaces.filter((w: any) => w.mode === "local")],
    [
      "re-addressed",
      (config: any) =>
        config.workspaces.map((w: any) => (w.mode === "remote" ? { ...w, remoteUrl: "http://mini.tailnet:9527" } : w)),
    ],
  ])("never resurrects a restored machine the user later %s", async (_label, edit) => {
    state.credentials = [
      { credentialRef: "machine-stale", remoteUrl: "http://mini-pc:9527" },
      { credentialRef: "machine-latest", remoteUrl: "http://mini-pc:9527" },
    ];
    const restored = JSON.parse(load()?.["argos-workspace-config"] ?? "{}");
    expect(restored.workspaces).toHaveLength(2);

    set("argos-workspace-config", JSON.stringify({ ...restored, workspaces: edit(restored) }));
    vi.advanceTimersByTime(250);

    // Next launch; the stale duplicate credential is still on disk.
    vi.resetModules();
    const { registerDesktopStateHandler } = await import("#/routes/desktopStateHandler");
    registerDesktopStateHandler();
    const next = JSON.parse(load()?.["argos-workspace-config"] ?? "{}");
    expect(next.workspaces).toEqual(edit(restored));
  });

  it("broadcasts writes to the other windows only", () => {
    const sender = { send: vi.fn(), isDestroyed: () => false };
    const other = { send: vi.fn(), isDestroyed: () => false };
    const closed = { send: vi.fn(), isDestroyed: () => true };
    state.contents = [sender, other, closed];
    load();

    set("workspace-nav-collapsed", "true", sender);
    set("workspace-nav-collapsed", "true", sender); // unchanged → no broadcast
    set("workspace-nav-collapsed", null, sender);

    expect(sender.send).not.toHaveBeenCalled();
    expect(closed.send).not.toHaveBeenCalled();
    expect(other.send.mock.calls).toEqual([
      ["desktop-state:changed", { key: "workspace-nav-collapsed", value: "true" }],
      ["desktop-state:changed", { key: "workspace-nav-collapsed", value: null }],
    ]);
  });

  it("flushes pending writes on quit", () => {
    load();
    set("argos:appearance", '{"themeMode":"dark"}');
    expect(savedValues()).not.toHaveProperty("argos:appearance");
    state.appListeners.get("will-quit")?.();
    expect(savedValues()["argos:appearance"]).toBe('{"themeMode":"dark"}');
  });

  it("moves an unreadable file aside instead of overwriting it", () => {
    state.files.set(STATE_FILE, "{corrupt");
    expect(load()).toEqual({});
    expect([...state.files.keys()].some((path) => path.startsWith(`${STATE_FILE}.corrupt-`))).toBe(true);
  });
});
