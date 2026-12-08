import { ipcRenderer } from "electron";
import { PERSISTED_STORAGE_KEYS } from "@argos/shared/persistentStorage";
import type { PersistentStorageBackend } from "@argos/shared/persistentStorage";

// Mirrors apps/desktop/src/main/routes/desktopStateHandler.ts.
const DESKTOP_STATE_LOAD_CHANNEL = "desktop-state:load";
const DESKTOP_STATE_SET_CHANNEL = "desktop-state:set";
const DESKTOP_STATE_CHANGED_CHANNEL = "desktop-state:changed";

function originLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Keys this origin still holds from before state moved to disk. */
function readLocalStorageSeed(storage: Storage | null): Record<string, string> {
  const seed: Record<string, string> = {};
  if (!storage) {
    return seed;
  }
  for (const key of PERSISTED_STORAGE_KEYS) {
    try {
      const value = storage.getItem(key);
      if (value !== null) {
        seed[key] = value;
      }
    } catch {
      // ignore unreadable entries
    }
  }
  return seed;
}

/**
 * Disk-backed storage for this window: one synchronous load from the main
 * process, then reads are served from memory and writes are sent to main
 * (which persists them and tells the other windows). Returns `null` when the
 * main process cannot provide the store, so callers keep using `localStorage`.
 */
export function createDesktopStorage(): PersistentStorageBackend | null {
  const storage = originLocalStorage();
  const seed = readLocalStorageSeed(storage);

  let snapshot: unknown;
  try {
    snapshot = ipcRenderer.sendSync(DESKTOP_STATE_LOAD_CHANNEL, seed);
  } catch (error) {
    console.warn("[preload] Failed to load desktop state:", error);
    return null;
  }
  if (!snapshot || typeof snapshot !== "object") {
    return null;
  }

  const values = new Map<string, string>();
  for (const [key, value] of Object.entries(snapshot as Record<string, unknown>)) {
    if (typeof value === "string") {
      values.set(key, value);
    }
  }

  // The disk store now owns these keys; drop the stale per-origin copies.
  for (const key of Object.keys(seed)) {
    try {
      storage?.removeItem(key);
    } catch {
      // best effort
    }
  }

  const listeners = new Set<(key: string) => void>();
  ipcRenderer.on(DESKTOP_STATE_CHANGED_CHANNEL, (_event, payload: unknown) => {
    if (!payload || typeof payload !== "object") {
      return;
    }
    const { key, value } = payload as { key?: unknown; value?: unknown };
    if (typeof key !== "string") {
      return;
    }
    if (typeof value === "string") {
      values.set(key, value);
    } else if (value === null) {
      values.delete(key);
    } else {
      return;
    }
    for (const listener of listeners) {
      try {
        listener(key);
      } catch (error) {
        console.warn("[preload] desktop state listener failed:", error);
      }
    }
  });

  return Object.freeze({
    getItem: (key: string): string | null => values.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      const next = String(value);
      if (values.get(key) === next) {
        return;
      }
      values.set(key, next);
      ipcRenderer.send(DESKTOP_STATE_SET_CHANNEL, key, next);
    },
    removeItem: (key: string): void => {
      if (!values.delete(key)) {
        return;
      }
      ipcRenderer.send(DESKTOP_STATE_SET_CHANNEL, key, null);
    },
    subscribe: (listener: (key: string) => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
}
