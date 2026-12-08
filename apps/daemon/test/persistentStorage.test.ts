import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  PERSISTENT_STORAGE_GLOBAL,
  getPersistentItem,
  isDiskBackedStorage,
  readPersistentJson,
  setPersistentItem,
  subscribePersistentStorage,
  writePersistentJson,
} from "@argos/shared/persistentStorage";
import type { PersistentStorageBackend } from "@argos/shared/persistentStorage";
import {
  WORKSPACE_CONFIG_STORAGE_KEY,
  readWorkspaceConfig,
  restoreMachinesFromCredentials,
  subscribeWorkspaceConfig,
  writeWorkspaceConfig,
} from "@argos/shared/workspaceConfig";
import type { WorkspaceConfig } from "@argos/shared/workspaceConfig";

const localValues = new Map<string, string>();

function createDiskBackend(): PersistentStorageBackend & { values: Map<string, string>; emit: (key: string) => void } {
  const values = new Map<string, string>();
  const listeners = new Set<(key: string) => void>();
  return {
    values,
    emit: (key) => listeners.forEach((listener) => listener(key)),
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

beforeEach(() => {
  localValues.clear();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => localValues.get(key) ?? null,
      setItem: (key: string, value: string) => localValues.set(key, value),
      removeItem: (key: string) => localValues.delete(key),
    },
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "localStorage");
  Reflect.deleteProperty(globalThis, PERSISTENT_STORAGE_GLOBAL);
});

describe("persistent storage", () => {
  test("falls back to localStorage outside the desktop app", () => {
    expect(isDiskBackedStorage()).toBe(false);
    writePersistentJson("favorites", ["a"]);
    expect(localValues.get("favorites")).toBe('["a"]');
    expect(readPersistentJson("favorites")).toEqual(["a"]);
  });

  test("uses the preload's disk store when present, leaving localStorage untouched", () => {
    const disk = createDiskBackend();
    Reflect.set(globalThis, PERSISTENT_STORAGE_GLOBAL, disk);

    setPersistentItem("argos:appearance", '{"themeMode":"dark"}');
    expect(disk.values.get("argos:appearance")).toBe('{"themeMode":"dark"}');
    expect(localValues.has("argos:appearance")).toBe(false);
    expect(getPersistentItem("argos:appearance")).toBe('{"themeMode":"dark"}');
  });

  test("returns null for corrupt JSON", () => {
    localValues.set("broken", "{not json");
    expect(readPersistentJson("broken")).toBeNull();
  });

  test("machine list reads and writes go to disk and other-window changes notify subscribers", () => {
    const disk = createDiskBackend();
    Reflect.set(globalThis, PERSISTENT_STORAGE_GLOBAL, disk);
    const config = readWorkspaceConfig();
    config.workspaces.push({
      id: "ws-mini",
      name: "Mini PC",
      mode: "remote",
      remoteUrl: "http://mini:9527",
      createdAt: 1,
    });
    writeWorkspaceConfig(config);
    expect(disk.values.get(WORKSPACE_CONFIG_STORAGE_KEY)).toContain("ws-mini");

    const seen: Array<Array<string>> = [];
    const unsubscribe = subscribeWorkspaceConfig((next) => seen.push(next.workspaces.map((w) => w.id)));
    disk.emit("unrelated-key");
    disk.emit(WORKSPACE_CONFIG_STORAGE_KEY);
    unsubscribe();
    disk.emit(WORKSPACE_CONFIG_STORAGE_KEY);
    expect(seen).toEqual([["local", "ws-mini"]]);
  });

  test("storage subscription in a browser follows the storage event", () => {
    const keys: Array<string | null> = [];
    const listeners = new Map<string, EventListener>();
    Object.assign(globalThis, {
      addEventListener: (type: string, listener: EventListener) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    });
    try {
      const unsubscribe = subscribePersistentStorage((key) => keys.push(key));
      listeners.get("storage")?.({ key: "a" } as unknown as Event);
      unsubscribe();
      expect(keys).toEqual(["a"]);
      expect(listeners.has("storage")).toBe(false);
    } finally {
      Reflect.deleteProperty(globalThis, "addEventListener");
      Reflect.deleteProperty(globalThis, "removeEventListener");
    }
  });
});

describe("restoring machines from stored credentials", () => {
  const localOnly = (): WorkspaceConfig => ({
    schemaVersion: 2,
    activeWorkspaceId: "local",
    workspaces: [{ id: "local", name: "This computer", mode: "local", remoteUrl: "", createdAt: 0 }],
  });

  test("re-adds one paired entry per lost machine, preferring the latest credential", () => {
    const { config, restored } = restoreMachinesFromCredentials(
      localOnly(),
      [
        { credentialRef: "machine-old", remoteUrl: "http://Mini-PC:9527/" },
        { credentialRef: "machine-other", remoteUrl: "https://build.example.test" },
        { credentialRef: "machine-new", remoteUrl: "http://mini-pc:9527" },
      ],
      42,
    );

    expect(restored).toHaveLength(2);
    expect(config.activeWorkspaceId).toBe("local");
    expect(config.workspaces.slice(1)).toMatchObject([
      { name: "build.example.test", remoteUrl: "https://build.example.test", credentialRef: "machine-other" },
      {
        name: "mini-pc",
        mode: "remote",
        remoteUrl: "http://mini-pc:9527",
        credentialRef: "machine-new",
        trustState: "paired",
        createdAt: 42,
      },
    ]);
    expect(new Set(config.workspaces.map((w) => w.id)).size).toBe(3);
  });

  test("skips credentials already referenced and addresses already listed", () => {
    const existing = localOnly();
    existing.workspaces.push(
      {
        id: "ws-a",
        name: "Renamed box",
        mode: "remote",
        remoteUrl: "http://mini-pc:9527",
        createdAt: 1,
        credentialRef: "machine-current",
      },
      { id: "ws-b", name: "Unpaired", mode: "remote", remoteUrl: "https://build.example.test/", createdAt: 2 },
    );

    const { config, restored } = restoreMachinesFromCredentials(existing, [
      { credentialRef: "machine-current", remoteUrl: "http://mini-pc:9527" },
      { credentialRef: "machine-stale", remoteUrl: "http://MINI-PC:9527" },
      { credentialRef: "machine-build", remoteUrl: "https://build.example.test" },
    ]);

    expect(restored).toEqual([]);
    expect(config).toBe(existing);
  });

  test("does nothing without credentials", () => {
    const existing = localOnly();
    expect(restoreMachinesFromCredentials(existing, []).config).toBe(existing);
  });
});
