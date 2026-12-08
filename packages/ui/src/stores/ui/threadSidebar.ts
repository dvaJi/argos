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
  diffSessionTransitions,
  omitKey,
  parseOverrideRecord,
  parseSnoozeRecord,
  parseTimestampRecord,
  pruneLifecycleEntries,
} from "./threadSidebarState";
import type { OverrideMap, SnoozeMap, TimestampMap } from "./threadSidebarState";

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

type ThreadStateMaps = Pick<ThreadSidebarState, "overrideById" | "snoozeById" | "returnedAtById">;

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

let threadStateWriteTimer: ReturnType<typeof setTimeout> | null = null;
let threadStateWriteInFlight: Promise<void> | null = null;
/** JSON of the last state this window wrote, to ignore the echo of its own change event. */
let lastWrittenThreadState: string | null = null;

function currentThreadState(): ThreadStateMaps {
  const { overrideById, snoozeById, returnedAtById } = threadSidebarStore.state;
  return { overrideById, snoozeById, returnedAtById };
}

async function writeThreadState(): Promise<void> {
  threadStateWriteTimer = null;
  if (!threadSidebarStore.state.threadStateLoaded) {
    return;
  }
  const value = serializeThreadState(currentThreadState());
  const json = JSON.stringify(value);
  if (json === lastWrittenThreadState) {
    return;
  }
  lastWrittenThreadState = json;
  const write = (async () => {
    try {
      await configClient.setSetting(THREAD_SIDEBAR_STATE_KEY, value);
    } catch (persistError) {
      lastWrittenThreadState = null;
      console.warn("[threadSidebar] Failed to persist thread state:", persistError);
    }
  })();
  threadStateWriteInFlight = write;
  await write;
  if (threadStateWriteInFlight === write) {
    threadStateWriteInFlight = null;
  }
}

/** Debounced write-back; a no-op until the daemon's state has been loaded and merged. */
function scheduleThreadStateWrite(): void {
  if (!threadSidebarStore.state.threadStateLoaded) {
    return;
  }
  if (threadStateWriteTimer) {
    clearTimeout(threadStateWriteTimer);
  }
  threadStateWriteTimer = setTimeout(() => void writeThreadState(), THREAD_STATE_WRITE_DEBOUNCE_MS);
}

/**
 * Load per-thread state from the active machine's daemon. Entries this window
 * recorded before the load finished win over the loaded ones (they are newer).
 * When the daemon has none yet, state from older builds' `localStorage` is
 * migrated once.
 */
export async function loadThreadSidebarState(): Promise<void> {
  let raw: ConfigEntryValues["thread_sidebar_state"] | undefined;
  try {
    raw = await configClient.getSetting(THREAD_SIDEBAR_STATE_KEY);
  } catch (loadError) {
    // e.g. a remote machine on an older daemon: keep state in memory only.
    console.warn("[threadSidebar] Failed to load thread state:", loadError);
    return;
  }

  let loaded = parseThreadState(raw);
  let migrated = false;
  if (raw === undefined) {
    const legacy = readLegacyThreadState();
    if (!isEmptyThreadState(legacy)) {
      loaded = legacy;
      migrated = true;
    }
  }

  const wasLoaded = threadSidebarStore.state.threadStateLoaded;
  const local = currentThreadState();
  const next: ThreadStateMaps = wasLoaded
    ? loaded
    : {
        overrideById: { ...loaded.overrideById, ...local.overrideById },
        snoozeById: { ...loaded.snoozeById, ...local.snoozeById },
        returnedAtById: { ...loaded.returnedAtById, ...local.returnedAtById },
      };
  if (raw !== undefined) {
    lastWrittenThreadState = JSON.stringify(serializeThreadState(loaded));
  }
  threadSidebarStore.setState((prev) => ({ ...prev, ...next, threadStateLoaded: true }));
  if (migrated) {
    clearLegacyThreadState();
  }
  if (migrated || (!wasLoaded && !isEmptyThreadState(local))) {
    scheduleThreadStateWrite();
  }
}

export async function loadThreadSidebarEnabled(): Promise<void> {
  void loadThreadSidebarLifecycle();
  if (!threadSidebarStore.state.threadStateLoaded) {
    void loadThreadSidebarState();
  }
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
      void reloadThreadStateFromDaemon();
    }
  });

  // A thread restored from the archive returns to Active (and is exempt from
  // auto-settle, so the next sweep cannot re-archive it).
  onSessionUnarchived((sessionId) => unsettleSession(sessionId));

  // Reflect session-status flips (turn start clears overrides, send →
  // working → returned, early snooze wake). TanStack Store's subscribe only passes the new state, so keep the
  // previous sessions in a closure to diff transitions.
  let previousSessions: Array<UISession> = sessionStore.state.sessions;
  let previousActiveSessionId: string | null = sessionStore.state.activeSessionId;
  let lifecycleSwept = false;
  sessionStore.subscribe((state) => {
    const current = threadSidebarStore.state;
    const transition = diffSessionTransitions(
      state.sessions,
      previousSessions,
      {
        overrideById: current.overrideById,
        workingSinceById: current.workingSinceById,
        returnedAtById: current.returnedAtById,
        snoozeById: current.snoozeById,
      },
      Date.now(),
    );
    previousSessions = state.sessions;
    if (transition.changed) {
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
    }
    // Opening a thread by any path (list click, Alt/⌘+N, original sidebar,
    // route restore) acknowledges its "Woke" notice.
    if (state.activeSessionId !== previousActiveSessionId) {
      previousActiveSessionId = state.activeSessionId;
      if (state.activeSessionId) {
        markThreadOpened(state.activeSessionId);
      }
    }
    // One-time prune once the whole history and the daemon's thread state are
    // loaded; with paging, an absent id is not proof of deletion until !hasMore.
    if (
      !lifecycleSwept &&
      threadSidebarStore.state.threadStateLoaded &&
      state.hasLoadedInitialPage &&
      state.sessions.length > 0 &&
      !state.hasMore
    ) {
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
    }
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

/**
 * Another window or device changed the thread state. Skipped while this
 * window has its own write pending (that write is newer) and for the echo of
 * this window's last write.
 */
async function reloadThreadStateFromDaemon(): Promise<void> {
  if (!threadSidebarStore.state.threadStateLoaded || threadStateWriteTimer || threadStateWriteInFlight) {
    return;
  }
  try {
    const raw = await configClient.getSetting(THREAD_SIDEBAR_STATE_KEY);
    if (raw === undefined || threadStateWriteTimer || threadStateWriteInFlight) {
      return;
    }
    const json = JSON.stringify(raw);
    if (json === lastWrittenThreadState) {
      return;
    }
    lastWrittenThreadState = json;
    threadSidebarStore.setState((prev) => ({ ...prev, ...parseThreadState(raw) }));
  } catch (loadError) {
    console.warn("[threadSidebar] Failed to reload thread state:", loadError);
  }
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
