import { app, ipcMain, webContents } from "electron";
import type { IpcMainEvent, WebContents } from "electron";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { PERSISTED_STORAGE_KEYS } from "@argos/shared/persistentStorage";
import {
  WORKSPACE_CONFIG_STORAGE_KEY,
  parseWorkspaceConfig,
  restoreMachinesFromCredentials,
} from "@argos/shared/workspaceConfig";
import { listStoredMachineCredentials } from "./daemonPortHandler";

/**
 * Disk-backed renderer state (`<userData>/desktop-state.json`).
 *
 * The UI is served from `http://127.0.0.1:<random port>`, so its
 * `localStorage` is a fresh, empty origin on every launch. State that must
 * survive a restart (the machine list above all) lives here instead and is
 * exposed to every window by the preload as `window.argosStorage`.
 *
 * Reads are synchronous (one `sendSync` per window at preload start, then
 * served from the window's snapshot); writes are fire-and-forget, debounced
 * to disk, and broadcast to the other windows.
 */

export const DESKTOP_STATE_LOAD_CHANNEL = "desktop-state:load";
export const DESKTOP_STATE_SET_CHANNEL = "desktop-state:set";
export const DESKTOP_STATE_CHANGED_CHANNEL = "desktop-state:changed";

const WRITE_DEBOUNCE_MS = 200;

type DesktopStateFile = {
  version: 1;
  /** Set once the first window has seeded keys from its `localStorage`. */
  localStorageMigrated: boolean;
  /**
   * Set once lost machines were restored from stored credentials. One-time on
   * purpose: from then on the list on disk is the source of truth, so a machine
   * the user removes (or re-addresses) is never resurrected from a stale
   * duplicate credential.
   */
  machinesRestored: boolean;
  values: Record<string, string>;
};

let state: DesktopStateFile | null = null;
let writeTimer: ReturnType<typeof setTimeout> | null = null;

function statePath(): string {
  return join(app.getPath("userData"), "desktop-state.json");
}

function emptyState(): DesktopStateFile {
  return { version: 1, localStorageMigrated: false, machinesRestored: false, values: {} };
}

function parseStateFile(raw: string): DesktopStateFile | null {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object") {
    return null;
  }
  const candidate = parsed as Record<string, unknown>;
  if (!candidate.values || typeof candidate.values !== "object" || Array.isArray(candidate.values)) {
    return null;
  }
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(candidate.values as Record<string, unknown>)) {
    if (typeof value === "string") {
      values[key] = value;
    }
  }
  return {
    version: 1,
    localStorageMigrated: candidate.localStorageMigrated === true,
    machinesRestored: candidate.machinesRestored === true,
    values,
  };
}

function loadState(): DesktopStateFile {
  if (state) {
    return state;
  }
  const path = statePath();
  if (!existsSync(path)) {
    state = emptyState();
    return state;
  }
  try {
    const parsed = parseStateFile(readFileSync(path, "utf8"));
    if (!parsed) {
      throw new Error("Unrecognized desktop state file");
    }
    state = parsed;
  } catch (error) {
    // Keep the unreadable file for inspection instead of silently overwriting it.
    const backupPath = `${path}.corrupt-${Date.now()}`;
    console.warn(`[DesktopState] Failed to read ${path}; moved to ${backupPath}:`, error);
    try {
      renameSync(path, backupPath);
    } catch {
      // best effort
    }
    state = emptyState();
  }
  return state;
}

function writeStateNow(): void {
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  if (!state) {
    return;
  }
  const path = statePath();
  const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporaryPath, JSON.stringify(state), { encoding: "utf8", flag: "wx", mode: 0o600 });
    renameSync(temporaryPath, path);
  } catch (error) {
    console.error("[DesktopState] Failed to write desktop state:", error);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}

function scheduleWrite(): void {
  if (writeTimer) {
    clearTimeout(writeTimer);
  }
  writeTimer = setTimeout(writeStateNow, WRITE_DEBOUNCE_MS);
}

/** Write pending changes immediately (app quit). */
export function flushDesktopState(): void {
  if (writeTimer) {
    writeStateNow();
  }
}

function seedFromLocalStorage(current: DesktopStateFile, seed: unknown): boolean {
  if (current.localStorageMigrated) {
    return false;
  }
  current.localStorageMigrated = true;
  if (seed && typeof seed === "object") {
    const seedValues = seed as Record<string, unknown>;
    for (const key of PERSISTED_STORAGE_KEYS) {
      const value = seedValues[key];
      // Disk always wins: the current origin's localStorage is usually empty or defaults.
      if (typeof value === "string" && !(key in current.values)) {
        current.values[key] = value;
      }
    }
  }
  return true;
}

function restoreLostMachines(current: DesktopStateFile): boolean {
  if (current.machinesRestored) {
    return false;
  }
  try {
    const config = parseWorkspaceConfig(current.values[WORKSPACE_CONFIG_STORAGE_KEY]);
    const { config: next, restored } = restoreMachinesFromCredentials(config, listStoredMachineCredentials());
    current.machinesRestored = true;
    if (restored.length > 0) {
      current.values[WORKSPACE_CONFIG_STORAGE_KEY] = JSON.stringify(next);
      console.log(`[DesktopState] Restored ${restored.length} paired machine(s) from stored credentials`);
    }
    return true;
  } catch (error) {
    // Unexpected; leave the flag unset so the next launch tries again.
    console.warn("[DesktopState] Failed to restore paired machines:", error);
    return false;
  }
}

function broadcastChange(sender: WebContents | null, key: string, value: string | null): void {
  for (const contents of webContents.getAllWebContents()) {
    if (contents === sender || contents.isDestroyed()) {
      continue;
    }
    contents.send(DESKTOP_STATE_CHANGED_CHANNEL, { key, value });
  }
}

function handleLoad(event: IpcMainEvent, seed: unknown): void {
  try {
    const current = loadState();
    const seeded = seedFromLocalStorage(current, seed);
    const restored = restoreLostMachines(current);
    if (seeded || restored) {
      writeStateNow();
    }
    event.returnValue = { ...current.values };
  } catch (error) {
    console.error("[DesktopState] Failed to load desktop state:", error);
    // The preload keeps using localStorage rather than an empty disk snapshot.
    event.returnValue = null;
  }
}

function handleSet(event: IpcMainEvent, key: unknown, value: unknown): void {
  if (typeof key !== "string" || (value !== null && typeof value !== "string")) {
    return;
  }
  const current = loadState();
  if (value === null) {
    if (!(key in current.values)) {
      return;
    }
    delete current.values[key];
  } else {
    if (current.values[key] === value) {
      return;
    }
    current.values[key] = value;
  }
  scheduleWrite();
  broadcastChange(event.sender ?? null, key, value);
}

export function registerDesktopStateHandler(): void {
  ipcMain.removeAllListeners(DESKTOP_STATE_LOAD_CHANNEL);
  ipcMain.on(DESKTOP_STATE_LOAD_CHANNEL, handleLoad);
  ipcMain.removeAllListeners(DESKTOP_STATE_SET_CHANNEL);
  ipcMain.on(DESKTOP_STATE_SET_CHANNEL, handleSet);
  if (typeof app.on === "function") {
    app.removeListener?.("will-quit", flushDesktopState);
    app.on("will-quit", flushDesktopState);
  }
}
