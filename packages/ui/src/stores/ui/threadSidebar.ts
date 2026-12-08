import { Store } from "@tanstack/store";
import { useSelector } from "@tanstack/react-store";
import { useEffect, useState } from "react";
import { createConfigClient } from "../../../api/ConfigClient";
import { readPersistentJson, subscribePersistentStorage, writePersistentJson } from "@argos/shared/persistentStorage";
import type { ConfigEntryValues } from "@argos/shared-contracts/routes";
import { onSessionUnarchived, sessionStore } from "./session";
import type { UISession } from "./session";
import {
  DEFAULT_LIFECYCLE_SETTINGS,
  daysToMs,
  normalizeLifecycleSettings,
  resolveSettled,
} from "#/components/threads/threadSidebarLogic";
import type { LifecycleContext, LifecycleSettings } from "#/components/threads/threadSidebarLogic";
import {
  applyThreadStateDelta,
  diffSessionTransitions,
  diffThreadState,
  isEmptyThreadStateDelta,
  omitKey,
  parseOverrideRecord,
  parseSnoozeRecord,
  parseTimestampRecord,
  pruneLifecycleEntries,
} from "./threadSidebarState";
import { onBeforeMachineSwitch } from "./workspace";
import type { OverrideMap, SnoozeMap, ThreadStateMaps, TimestampMap } from "./threadSidebarState";

/**
 * Thread sidebar experiment state (v3, t3code inbox model —
 * docs/features/thread-sidebar-v3).
 *
 * When enabled, the main left sidebar renders a t3code-style lifecycle view
 * (Pinned / Working / Active / Snoozed / Settled) instead of the agent/project
 * history grouping. The flag is daemon-persisted (`thread_sidebar_enabled`),
 * off by default, toggled from Settings → Appearance.
 *
 * Per-thread lifecycle state lives on the daemon that owns the threads
 * (`thread_sidebar_state`), so it survives restarts and follows the machine:
 *  - `overrideById`: manual settle / un-settle (un-settle exempts auto-settle).
 *  - `snoozeById`: wake time + snoozed-at (+ early wake). Kept after waking so
 *    rows show "Woke" until the thread is opened or the notice dismissed.
 *  - `returnedAtById`: observed working → idle time; drives the inbox sort.
 * Until that state has loaded (`threadStateLoaded`), nothing is written back
 * and no destructive sweep runs: an older daemon that rejects the key, or a
 * failed load, must never push empty state or auto-settle exempted threads.
 * Session transitions wait for the load to settle, so first-observation
 * defaults never replace saved values. Writes replay only this window's
 * per-thread changes onto the latest daemon state (other windows and devices
 * write the same entry).
 *
 * Window-local:
 *  - `workingSinceById`: last send time; drives the Working sort + elapsed pill.
 *  - shelf flags (collapsed by default, like t3code), a per-device preference.
 *
 * Pure pieces live in `threadSidebarState.ts`; view rules in
 * `components/threads/threadSidebarLogic.ts`.
 */

const THREAD_SIDEBAR_ENABLED_KEY = "thread_sidebar_enabled";
const THREAD_SIDEBAR_LIFECYCLE_KEY = "thread_sidebar_lifecycle";
const THREAD_SIDEBAR_STATE_KEY = "thread_sidebar_state";
const THREAD_STATE_WRITE_DEBOUNCE_MS = 500;
// Pre-daemon storage of per-thread state, read once to migrate it.
const OVERRIDE_STORAGE_KEY = "argos:thread-sidebar:override";
const LEGACY_SETTLED_STORAGE_KEY = "argos:thread-sidebar:settled";
const SNOOZED_STORAGE_KEY = "argos:thread-sidebar:snoozed";
const WORKING_SINCE_STORAGE_KEY = "argos:thread-sidebar:working-since";
const RETURNED_AT_STORAGE_KEY = "argos:thread-sidebar:returned-at";
const SHELF_KEYS = {
  working: "argos:thread-sidebar:working-expanded",
  snoozed: "argos:thread-sidebar:snoozed-expanded",
  settled: "argos:thread-sidebar:settled-expanded",
} as const;

export type ThreadShelf = keyof typeof SHELF_KEYS;

const SHELF_STORAGE_KEYS = new Set<string>(Object.values(SHELF_KEYS));

/** Window-local `localStorage` (working-since observations and the legacy per-thread keys). */
function readJson(key: string): unknown {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* best-effort */
  }
}

// t3code defaults every shelf to collapsed.
const loadShelf = (shelf: ThreadShelf): boolean => readPersistentJson(SHELF_KEYS[shelf]) === true;
const loadShelves = (): Record<ThreadShelf, boolean> => ({
  working: loadShelf("working"),
  snoozed: loadShelf("snoozed"),
  settled: loadShelf("settled"),
});

const persistWorkingSince = (byId: TimestampMap) => writeJson(WORKING_SINCE_STORAGE_KEY, byId);

function parseThreadState(raw: ConfigEntryValues["thread_sidebar_state"] | undefined): ThreadStateMaps {
  return {
    overrideById: parseOverrideRecord(raw?.overrides, null),
    snoozeById: parseSnoozeRecord(raw?.snoozes),
    returnedAtById: parseTimestampRecord(raw?.returnedAt),
  };
}

function serializeThreadState(maps: ThreadStateMaps): ConfigEntryValues["thread_sidebar_state"] {
  return {
    overrides: { v: 3, byId: maps.overrideById },
    snoozes: { v: 2, byId: maps.snoozeById },
    returnedAt: maps.returnedAtById,
  };
}

/** Per-thread state kept by older builds in window `localStorage`. */
function readLegacyThreadState(): ThreadStateMaps {
  return {
    overrideById: parseOverrideRecord(readJson(OVERRIDE_STORAGE_KEY), readJson(LEGACY_SETTLED_STORAGE_KEY)),
    snoozeById: parseSnoozeRecord(readJson(SNOOZED_STORAGE_KEY)),
    returnedAtById: parseTimestampRecord(readJson(RETURNED_AT_STORAGE_KEY)),
  };
}

function clearLegacyThreadState(): void {
  if (typeof window === "undefined") {
    return;
  }
  for (const key of [OVERRIDE_STORAGE_KEY, LEGACY_SETTLED_STORAGE_KEY, SNOOZED_STORAGE_KEY, RETURNED_AT_STORAGE_KEY]) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* best-effort */
    }
  }
}

const EMPTY_THREAD_STATE: ThreadStateMaps = { overrideById: {}, snoozeById: {}, returnedAtById: {} };

const isEmptyThreadState = (maps: ThreadStateMaps): boolean =>
  Object.keys(maps.overrideById).length === 0 &&
  Object.keys(maps.snoozeById).length === 0 &&
  Object.keys(maps.returnedAtById).length === 0;

export interface ThreadSidebarState {
  enabled: boolean;
  enabledLoaded: boolean;
  overrideById: OverrideMap;
  snoozeById: SnoozeMap;
  workingSinceById: TimestampMap;
  returnedAtById: TimestampMap;
  shelfExpanded: Record<ThreadShelf, boolean>;
  /** Per-thread state loaded from the daemon; gates write-back, pruning and sweeps. */
  threadStateLoaded: boolean;
  /** Settle / archive / delete timers (daemon-persisted config entry). */
  lifecycleSettings: LifecycleSettings;
  /** Sweeps wait for the persisted timers so defaults never act on a user's "Off". */
  lifecycleLoaded: boolean;
}

export const threadSidebarStore = new Store<ThreadSidebarState>({
  enabled: false,
  enabledLoaded: false,
  overrideById: {},
  snoozeById: {},
  workingSinceById: parseTimestampRecord(readJson(WORKING_SINCE_STORAGE_KEY)),
  returnedAtById: {},
  shelfExpanded: loadShelves(),
  threadStateLoaded: false,
  lifecycleSettings: DEFAULT_LIFECYCLE_SETTINGS,
  lifecycleLoaded: false,
});

const configClient = createConfigClient();

async function loadThreadSidebarLifecycle(): Promise<void> {
  try {
    const raw = await configClient.getSetting(THREAD_SIDEBAR_LIFECYCLE_KEY);
    threadSidebarStore.setState((prev) => ({
      ...prev,
      lifecycleSettings: normalizeLifecycleSettings(raw),
      lifecycleLoaded: true,
    }));
  } catch (loadError) {
    console.warn("[threadSidebar] Failed to load lifecycle settings:", loadError);
  }
}

async function setThreadSidebarLifecycle(next: LifecycleSettings): Promise<void> {
  const previous = threadSidebarStore.state.lifecycleSettings;
  threadSidebarStore.setState((prev) => ({ ...prev, lifecycleSettings: next }));
  try {
    await configClient.setSetting(THREAD_SIDEBAR_LIFECYCLE_KEY, next);
  } catch (persistError) {
    console.warn("[threadSidebar] Failed to persist lifecycle settings:", persistError);
    threadSidebarStore.setState((prev) => ({ ...prev, lifecycleSettings: previous }));
  }
}

// --- Per-thread state on the daemon ---

/** State last known to be on the daemon; local changes are diffed against it. */
let syncedThreadState: ThreadStateMaps = EMPTY_THREAD_STATE;
/** The load finished (successfully or not); session transitions may run. */
let threadStateSettled = false;
/** Legacy localStorage keys to clear once a write has reached the daemon. */
let legacyClearPending = false;
let threadStateWriteTimer: ReturnType<typeof setTimeout> | null = null;
let threadStateSync: Promise<void> | null = null;
let threadStateSyncAgain = false;
/** Hook for the session subscription below (transitions + prune after the load). */
let onThreadStateSettled: () => void = () => {};

function currentThreadState(): ThreadStateMaps {
  const { overrideById, snoozeById, returnedAtById } = threadSidebarStore.state;
  return { overrideById, snoozeById, returnedAtById };
}

/**
 * Fetch the latest daemon state, replay this window's changes onto it, and
 * write the result when there were any. Also how other windows' changes are
 * picked up. Serialized: a request during a sync reruns it afterwards.
 */
function syncThreadState(): Promise<void> {
  if (threadStateWriteTimer) {
    clearTimeout(threadStateWriteTimer);
    threadStateWriteTimer = null;
  }
  if (!threadSidebarStore.state.threadStateLoaded) {
    return Promise.resolve();
  }
  if (threadStateSync) {
    threadStateSyncAgain = true;
    return threadStateSync;
  }
  const run = (async () => {
    do {
      threadStateSyncAgain = false;
      try {
        const remote = parseThreadState(await configClient.getSetting(THREAD_SIDEBAR_STATE_KEY));
        const delta = diffThreadState(currentThreadState(), syncedThreadState);
        const merged = applyThreadStateDelta(remote, delta);
        threadSidebarStore.setState((prev) => ({ ...prev, ...merged }));
        syncedThreadState = remote;
        if (!isEmptyThreadStateDelta(delta)) {
          await configClient.setSetting(THREAD_SIDEBAR_STATE_KEY, serializeThreadState(merged));
          syncedThreadState = merged;
        }
        if (legacyClearPending) {
          legacyClearPending = false;
          clearLegacyThreadState();
        }
      } catch (syncError) {
        // Local changes stay pending (still differ from syncedThreadState) and go with the next sync.
        console.warn("[threadSidebar] Failed to sync thread state:", syncError);
      }
    } while (threadStateSyncAgain);
  })();
  threadStateSync = run.finally(() => {
    threadStateSync = null;
  });
  return threadStateSync;
}

/** Debounced write-back; a no-op until the daemon's state has been loaded. */
function scheduleThreadStateWrite(): void {
  if (!threadSidebarStore.state.threadStateLoaded) {
    return;
  }
  if (threadStateWriteTimer) {
    clearTimeout(threadStateWriteTimer);
  }
  threadStateWriteTimer = setTimeout(() => void syncThreadState(), THREAD_STATE_WRITE_DEBOUNCE_MS);
}

/** Write pending changes now (before a machine switch points the bridge elsewhere). */
export async function flushThreadSidebarState(): Promise<void> {
  if (threadStateWriteTimer || threadStateSync) {
    await syncThreadState();
  }
}

/**
 * Load per-thread state from the active machine's daemon. Changes this window
 * made before the load finished are kept on top of it. When the daemon has
 * none yet, state from older builds' `localStorage` is migrated (and cleared
 * only once the daemon has it).
 */
export async function loadThreadSidebarState(): Promise<void> {
  if (threadSidebarStore.state.threadStateLoaded) {
    return;
  }
  let raw: ConfigEntryValues["thread_sidebar_state"] | undefined;
  try {
    raw = await configClient.getSetting(THREAD_SIDEBAR_STATE_KEY);
  } catch (loadError) {
    // e.g. a remote machine on an older daemon: keep state in memory only.
    console.warn("[threadSidebar] Failed to load thread state:", loadError);
    threadStateSettled = true;
    onThreadStateSettled();
    return;
  }

  const remote = parseThreadState(raw);
  let base = remote;
  if (raw === undefined) {
    const legacy = readLegacyThreadState();
    if (!isEmptyThreadState(legacy)) {
      base = legacy;
      legacyClearPending = true;
    }
  }
  const merged = applyThreadStateDelta(base, diffThreadState(currentThreadState(), EMPTY_THREAD_STATE));
  syncedThreadState = remote;
  threadStateSettled = true;
  threadSidebarStore.setState((prev) => ({ ...prev, ...merged, threadStateLoaded: true }));
  onThreadStateSettled();
  if (!isEmptyThreadStateDelta(diffThreadState(currentThreadState(), syncedThreadState))) {
    scheduleThreadStateWrite();
  }
}

export async function loadThreadSidebarEnabled(): Promise<void> {
  void loadThreadSidebarLifecycle();
  void loadThreadSidebarState();
  try {
    const enabled = (await configClient.getSetting(THREAD_SIDEBAR_ENABLED_KEY)) ?? false;
    threadSidebarStore.setState((prev) => ({ ...prev, enabled: Boolean(enabled), enabledLoaded: true }));
  } catch (loadError) {
    console.warn("[threadSidebar] Failed to load experiment flag:", loadError);
    threadSidebarStore.setState((prev) => ({ ...prev, enabled: false, enabledLoaded: true }));
  }
}

async function setThreadSidebarEnabled(enabled: boolean): Promise<void> {
  threadSidebarStore.setState((prev) => ({ ...prev, enabled }));
  try {
    await configClient.setSetting(THREAD_SIDEBAR_ENABLED_KEY, enabled);
  } catch (persistError) {
    console.warn("[threadSidebar] Failed to persist experiment flag:", persistError);
    threadSidebarStore.setState((prev) => ({ ...prev, enabled: !enabled }));
  }
}

if (typeof window !== "undefined") {
  // Live-sync the experiment flag across windows (settings → main window).
  configClient.onEntriesChanged((payload) => {
    if (payload.changedKeys.includes(THREAD_SIDEBAR_ENABLED_KEY)) {
      void loadThreadSidebarEnabled();
    } else if (payload.changedKeys.includes(THREAD_SIDEBAR_LIFECYCLE_KEY)) {
      void loadThreadSidebarLifecycle();
    }
    if (payload.changedKeys.includes(THREAD_SIDEBAR_STATE_KEY)) {
      // Another window or device (or this window's own write; syncing again is harmless).
      void syncThreadState();
    }
  });

  // A thread restored from the archive returns to Active (and is exempt from
  // auto-settle, so the next sweep cannot re-archive it).
  onSessionUnarchived((sessionId) => unsettleSession(sessionId));

  // Pending per-thread changes belong to the current machine: write them
  // before the switch points the bridge at another daemon.
  onBeforeMachineSwitch(flushThreadSidebarState);

  // Reflect session-status flips (turn start clears overrides, send →
  // working → returned, early snooze wake). TanStack Store's subscribe only passes the new state, so keep the
  // previous sessions in a closure to diff transitions. Nothing is diffed until
  // the daemon state has settled: first observations seed defaults (e.g.
  // returnedAt from updatedAt) only where no saved value exists.
  let previousSessions: Array<UISession> = [];
  let previousActiveSessionId: string | null = sessionStore.state.activeSessionId;
  let lifecycleSwept = false;

  const applySessionTransitions = (sessions: Array<UISession>) => {
    if (!threadStateSettled) {
      return;
    }
    const current = threadSidebarStore.state;
    const transition = diffSessionTransitions(
      sessions,
      previousSessions,
      {
        overrideById: current.overrideById,
        workingSinceById: current.workingSinceById,
        returnedAtById: current.returnedAtById,
        snoozeById: current.snoozeById,
      },
      Date.now(),
    );
    previousSessions = sessions;
    if (!transition.changed) {
      return;
    }
    threadSidebarStore.setState((prev) => ({ ...prev, ...transition.next }));
    if (transition.next.workingSinceById !== current.workingSinceById) {
      persistWorkingSince(transition.next.workingSinceById);
    }
    if (
      transition.next.returnedAtById !== current.returnedAtById ||
      transition.next.snoozeById !== current.snoozeById ||
      transition.next.overrideById !== current.overrideById
    ) {
      scheduleThreadStateWrite();
    }
  };

  // One-time prune once the whole history and the daemon's thread state are
  // loaded; with paging, an absent id is not proof of deletion until !hasMore.
  const pruneOnce = (state: typeof sessionStore.state) => {
    if (
      lifecycleSwept ||
      !threadSidebarStore.state.threadStateLoaded ||
      !state.hasLoadedInitialPage ||
      state.sessions.length === 0 ||
      state.hasMore
    ) {
      return;
    }
    lifecycleSwept = true;
    const latest = threadSidebarStore.state;
    const pruned = pruneLifecycleEntries(
      {
        overrideById: latest.overrideById,
        snoozeById: latest.snoozeById,
        workingSinceById: latest.workingSinceById,
        returnedAtById: latest.returnedAtById,
      },
      new Set(state.sessions.map((session) => session.id)),
    );
    if (pruned.changed) {
      threadSidebarStore.setState((prev) => ({ ...prev, ...pruned.next }));
      persistAll(pruned.next);
    }
  };

  onThreadStateSettled = () => {
    applySessionTransitions(sessionStore.state.sessions);
    pruneOnce(sessionStore.state);
  };

  sessionStore.subscribe((state) => {
    applySessionTransitions(state.sessions);
    // Opening a thread by any path (list click, Alt/⌘+N, original sidebar,
    // route restore) acknowledges its "Woke" notice.
    if (state.activeSessionId !== previousActiveSessionId) {
      previousActiveSessionId = state.activeSessionId;
      if (state.activeSessionId) {
        markThreadOpened(state.activeSessionId);
      }
    }
    pruneOnce(state);
  });

  // Shelf flags changed in another window. Per-thread state syncs through the
  // daemon (config.entries.changed above); workingSinceById is per-window.
  subscribePersistentStorage((key) => {
    if (key !== null && !SHELF_STORAGE_KEYS.has(key)) {
      return;
    }
    threadSidebarStore.setState((prev) => ({ ...prev, shelfExpanded: loadShelves() }));
  });
}

function persistAll(
  maps: Pick<ThreadSidebarState, "overrideById" | "snoozeById" | "workingSinceById" | "returnedAtById">,
) {
  persistWorkingSince(maps.workingSinceById);
  scheduleThreadStateWrite();
}

function setOverrides(next: OverrideMap): void {
  threadSidebarStore.setState((prev) => ({ ...prev, overrideById: next }));
  scheduleThreadStateWrite();
}

function setSnoozes(next: SnoozeMap): void {
  threadSidebarStore.setState((prev) => ({ ...prev, snoozeById: next }));
  scheduleThreadStateWrite();
}

// --- Settle / un-settle ---

/** Manual settle. Callers also unpin (settle beats pin, as in t3code). Clears any snooze. */
export function settleSession(id: string): void {
  setOverrides({ ...threadSidebarStore.state.overrideById, [id]: { state: "settled", at: Date.now() } });
  unsnoozeSession(id);
}

/** Manual un-settle: returns to Active and exempts the thread from auto-settle. */
export function unsettleSession(id: string): void {
  setOverrides({ ...threadSidebarStore.state.overrideById, [id]: { state: "active", at: Date.now() } });
}

/**
 * Sending a message starts a turn: like t3code, clear any override (the
 * thread is live again and its inactivity clock restarts) and wake it.
 */
export function resumeThreadOnSend(id: string): void {
  const next = omitKey(threadSidebarStore.state.overrideById, id);
  if (next !== threadSidebarStore.state.overrideById) {
    setOverrides(next);
  }
  unsnoozeSession(id);
}

// --- Snooze (UI-only; wake evaluation happens in the renderer) ---

export function snoozeSession(id: string, until: number): void {
  setSnoozes({ ...threadSidebarStore.state.snoozeById, [id]: { until, at: Date.now() } });
}

export function unsnoozeSession(id: string): void {
  const next = omitKey(threadSidebarStore.state.snoozeById, id);
  if (next !== threadSidebarStore.state.snoozeById) {
    setSnoozes(next);
  }
}

/**
 * Opening a thread acknowledges a "Woke" notice (and a manual wake clears the
 * snooze). The wake time is stamped as the thread's latest activity first:
 * deleting the snooze entry alone would drop the thread back to its old inbox
 * position, where activity older than the settle horizon would instantly
 * re-settle it (and make it archive-eligible again).
 */
export function markThreadOpened(id: string): void {
  const entry = threadSidebarStore.state.snoozeById[id];
  if (!entry || (entry.wokeAt === undefined && entry.until > Date.now())) {
    return;
  }
  const wokeAt = entry.wokeAt ?? Date.now();
  const returnedAtById = threadSidebarStore.state.returnedAtById;
  if ((returnedAtById[id] ?? 0) < wokeAt) {
    const next = { ...returnedAtById, [id]: wokeAt };
    threadSidebarStore.setState((prev) => ({ ...prev, returnedAtById: next }));
    scheduleThreadStateWrite();
  }
  unsnoozeSession(id);
}

// --- Shelves ---

export function setShelfExpanded(shelf: ThreadShelf, expanded: boolean): void {
  threadSidebarStore.setState((prev) => ({ ...prev, shelfExpanded: { ...prev.shelfExpanded, [shelf]: expanded } }));
  writePersistentJson(SHELF_KEYS[shelf], expanded);
}

// --- Deletion cleanup ---

/** Remove a deleted session's lifecycle entries (called from every delete path). */
export function notifySessionDeleted(id: string): void {
  const prev = threadSidebarStore.state;
  const next = {
    overrideById: omitKey(prev.overrideById, id),
    snoozeById: omitKey(prev.snoozeById, id),
    workingSinceById: omitKey(prev.workingSinceById, id),
    returnedAtById: omitKey(prev.returnedAtById, id),
  };
  if (
    next.overrideById === prev.overrideById &&
    next.snoozeById === prev.snoozeById &&
    next.workingSinceById === prev.workingSinceById &&
    next.returnedAtById === prev.returnedAtById
  ) {
    return;
  }
  threadSidebarStore.setState((state) => ({ ...state, ...next }));
  persistAll(next);
}

// --- Effective settled (shared rule: list, banner, agent switcher) ---

export function lifecycleContext(state: ThreadSidebarState, now: number): LifecycleContext {
  return {
    overrideById: state.overrideById,
    snoozeById: state.snoozeById,
    workingSinceById: state.workingSinceById,
    returnedAtById: state.returnedAtById,
    now,
    autoSettleAfterMs: daysToMs(state.lifecycleSettings.autoSettleDays),
  };
}

/** Minute clock for consumers that only need coarse time (auto-settle). */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(interval);
  }, []);
  return now;
}

/** React hook: effective settled state (manual or auto) for one session id. */
export function useIsSessionSettled(id: string | null | undefined): boolean {
  const now = useMinuteClock();
  const state = useSelector(threadSidebarStore);
  const session = useSelector(sessionStore, (s) =>
    id ? s.sessions.find((candidate) => candidate.id === id) : undefined,
  );
  if (!id) {
    return false;
  }
  if (!session) {
    return state.overrideById[id]?.state === "settled";
  }
  return resolveSettled(session, lifecycleContext(state, now)).settled;
}

export function useThreadSidebarStore() {
  const state = useSelector(threadSidebarStore);
  return {
    ...state,
    loadThreadSidebarEnabled,
    setThreadSidebarEnabled,
    loadThreadSidebarLifecycle,
    setThreadSidebarLifecycle,
  };
}
