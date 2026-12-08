import { unsafeCoerce } from "./lib/coerce";

/**
 * Durable key/value storage for renderer state that must survive restarts.
 *
 * The desktop shell loads the UI from `http://127.0.0.1:<port>`, and the local
 * daemon picks a new port on every launch. `localStorage` is scoped per origin
 * (port included), so anything kept only there is effectively lost on each
 * restart. Inside the desktop app the preload exposes a disk-backed store
 * (`window.argosStorage`, persisted by the main process in
 * `<userData>/desktop-state.json`); every other host (browser, tests) falls
 * back to `localStorage`.
 *
 * The backend is resolved on every call: the preload bundle and the UI bundle
 * each carry their own copy of this module, so a module-level "install" in one
 * would be invisible to the other.
 */

export const PERSISTENT_STORAGE_GLOBAL = "argosStorage";

/**
 * Keys that used to live only in `localStorage` and now belong on disk. The
 * preload seeds any of them still present in the current origin's
 * `localStorage` into the disk store once (disk always wins).
 */
export const PERSISTED_STORAGE_KEYS = [
  "argos-workspace-config",
  "composer-model-favorites:v1",
  "argos:appearance",
  "chat-sidepanel-width",
  "workspace-nav-collapsed",
  "workspace-nav-width",
  "argos:thread-sidebar:working-expanded",
  "argos:thread-sidebar:snoozed-expanded",
  "argos:thread-sidebar:settled-expanded",
  "agent-plan-collapsed:v1",
  "agent-plan-collapsed",
  "plan-card-dismissed:v1",
] as const;

export interface PersistentStorageBackend {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** Changes made by *other* windows (mirrors the `storage` event). */
  subscribe(listener: (key: string) => void): () => void;
}

function isBackend(value: unknown): value is PersistentStorageBackend {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.getItem === "function" &&
    typeof candidate.setItem === "function" &&
    typeof candidate.removeItem === "function" &&
    typeof candidate.subscribe === "function"
  );
}

function diskBackend(): PersistentStorageBackend | null {
  const exposed = unsafeCoerce<Record<string, unknown>>(globalThis)[PERSISTENT_STORAGE_GLOBAL];
  return isBackend(exposed) ? exposed : null;
}

function localStorageArea(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** True when values persist to disk (desktop app) rather than per-origin `localStorage`. */
export function isDiskBackedStorage(): boolean {
  return diskBackend() !== null;
}

export function getPersistentItem(key: string): string | null {
  const disk = diskBackend();
  if (disk) {
    return disk.getItem(key);
  }
  return localStorageArea()?.getItem(key) ?? null;
}

export function setPersistentItem(key: string, value: string): void {
  const disk = diskBackend();
  if (disk) {
    disk.setItem(key, value);
    return;
  }
  localStorageArea()?.setItem(key, value);
}

export function removePersistentItem(key: string): void {
  const disk = diskBackend();
  if (disk) {
    disk.removeItem(key);
    return;
  }
  localStorageArea()?.removeItem(key);
}

/** Parsed JSON value, or `null` when missing or corrupt. */
export function readPersistentJson(key: string): unknown {
  try {
    const raw = getPersistentItem(key);
    return raw === null ? null : (JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

/** Best-effort JSON write; storage failures are swallowed (callers keep in-memory state). */
export function writePersistentJson(key: string, value: unknown): void {
  try {
    setPersistentItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable or full */
  }
}

/**
 * Listen for changes made by other windows. `key` is `null` when the whole
 * store was cleared (browser `storage` event semantics).
 */
export function subscribePersistentStorage(listener: (key: string | null) => void): () => void {
  const disk = diskBackend();
  if (disk) {
    return disk.subscribe((key) => listener(key));
  }
  const eventTarget = unsafeCoerce<{
    addEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
    removeEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
  }>(globalThis);
  if (typeof eventTarget.addEventListener !== "function" || typeof eventTarget.removeEventListener !== "function") {
    return () => {};
  }
  const handleStorage = (event: StorageEvent) => listener(event.key);
  eventTarget.addEventListener("storage", handleStorage as EventListener);
  return () => eventTarget.removeEventListener?.("storage", handleStorage as EventListener);
}
