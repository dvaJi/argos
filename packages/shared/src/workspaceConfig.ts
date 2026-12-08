import { readConfig } from "./serverConfig";
import { unsafeCoerce } from "./lib/coerce";
import { getPersistentItem, setPersistentItem, subscribePersistentStorage } from "./persistentStorage";

export const WORKSPACE_CONFIG_STORAGE_KEY = "argos-workspace-config";
export const WORKSPACE_CONFIG_CHANGED_EVENT = "argos:workspace-config:changed";
export const WORKSPACE_CONFIG_VERSION = 2;

export type WorkspaceMode = "local" | "remote";
export type WorkspaceTrustState = "managed-local" | "paired" | "pairing-required" | "identity-changed";

export type WorkspaceEntry = {
  id: string;
  name: string;
  mode: WorkspaceMode;
  remoteUrl: string;
  createdAt: number;
  /** Opaque native secure-storage reference for a paired remote machine. */
  credentialRef?: string;
  /** Stable identity reported by the remote daemon after verification. */
  environmentId?: string;
  lastKnownServerVersion?: string;
  lastKnownProtocolVersion?: number;
  lastKnownCapabilities?: Array<string>;
  lastConnectedAt?: number;
  trustState?: WorkspaceTrustState;
};

/** User-facing machine record; WorkspaceEntry remains the storage-compatible name. */
export type MachineEntry = WorkspaceEntry;

export type WorkspaceConfig = {
  schemaVersion?: number;
  workspaces: Array<WorkspaceEntry>;
  activeWorkspaceId: string;
};

export const LOCAL_WORKSPACE_ID = "local";

const LOCAL_WORKSPACE_ENTRY: WorkspaceEntry = {
  id: LOCAL_WORKSPACE_ID,
  name: "This computer",
  mode: "local",
  remoteUrl: "",
  createdAt: 0,
  trustState: "managed-local",
};

export const DEFAULT_WORKSPACE_CONFIG: WorkspaceConfig = {
  schemaVersion: WORKSPACE_CONFIG_VERSION,
  workspaces: [{ ...LOCAL_WORKSPACE_ENTRY }],
  activeWorkspaceId: LOCAL_WORKSPACE_ID,
};

function isWorkspaceEntry(value: unknown): value is WorkspaceEntry {
  if (!value || typeof value !== "object") {
    return false;
  }
  const c = value as Record<string, unknown>;
  return (
    typeof c.id === "string" &&
    typeof c.name === "string" &&
    (c.mode === "local" || c.mode === "remote") &&
    typeof c.remoteUrl === "string" &&
    typeof c.createdAt === "number" &&
    (c.credentialRef === undefined || typeof c.credentialRef === "string") &&
    (c.environmentId === undefined || typeof c.environmentId === "string") &&
    (c.lastKnownServerVersion === undefined || typeof c.lastKnownServerVersion === "string") &&
    (c.lastKnownProtocolVersion === undefined || typeof c.lastKnownProtocolVersion === "number") &&
    (c.lastKnownCapabilities === undefined ||
      (Array.isArray(c.lastKnownCapabilities) &&
        c.lastKnownCapabilities.every((capability) => typeof capability === "string"))) &&
    (c.lastConnectedAt === undefined || typeof c.lastConnectedAt === "number") &&
    (c.trustState === undefined ||
      c.trustState === "managed-local" ||
      c.trustState === "paired" ||
      c.trustState === "pairing-required" ||
      c.trustState === "identity-changed")
  );
}

function isWorkspaceConfig(value: unknown): value is WorkspaceConfig {
  if (!value || typeof value !== "object") {
    return false;
  }
  const c = value as Record<string, unknown>;
  return Array.isArray(c.workspaces) && c.workspaces.every(isWorkspaceEntry) && typeof c.activeWorkspaceId === "string";
}

function migrateFromServerConfig(config: WorkspaceConfig): WorkspaceConfig {
  const normalized: WorkspaceConfig = {
    ...config,
    schemaVersion: WORKSPACE_CONFIG_VERSION,
    workspaces: config.workspaces.map((workspace) => ({
      ...workspace,
      trustState:
        workspace.trustState ??
        (workspace.mode === "local" ? "managed-local" : workspace.credentialRef ? "paired" : "pairing-required"),
    })),
  };
  if (normalized.workspaces.length > 1) {
    return normalized;
  }

  try {
    const legacy = readConfig();
    if (legacy.mode === "remote" && legacy.remoteUrl) {
      const remoteId = `remote-${Date.now()}`;
      const remoteEntry: WorkspaceEntry = {
        id: remoteId,
        name: new URL(legacy.remoteUrl.replace(/\/$/, "")).hostname || "Remote",
        mode: "remote",
        remoteUrl: legacy.remoteUrl,
        createdAt: Date.now(),
        trustState: "pairing-required",
      };
      return {
        workspaces: [{ ...LOCAL_WORKSPACE_ENTRY }, remoteEntry],
        activeWorkspaceId: remoteId,
      };
    }
  } catch {
    // ignore migration errors
  }

  return normalized;
}

/** Parse a stored config string; falls back to the default (local-only) config. */
export function parseWorkspaceConfig(raw: string | null | undefined): WorkspaceConfig {
  try {
    if (raw) {
      const parsed = JSON.parse(raw);
      if (isWorkspaceConfig(parsed)) {
        return migrateFromServerConfig(parsed);
      }
    }
  } catch {
    // ignore corrupted entries
  }
  return {
    ...DEFAULT_WORKSPACE_CONFIG,
    schemaVersion: WORKSPACE_CONFIG_VERSION,
    workspaces: DEFAULT_WORKSPACE_CONFIG.workspaces.map((workspace) => ({
      ...workspace,
      trustState: "managed-local",
    })),
  };
}

export function readWorkspaceConfig(): WorkspaceConfig {
  return parseWorkspaceConfig(getPersistentItem(WORKSPACE_CONFIG_STORAGE_KEY));
}

export function writeWorkspaceConfig(config: WorkspaceConfig): void {
  setPersistentItem(WORKSPACE_CONFIG_STORAGE_KEY, JSON.stringify(config));
}

/** Comparable form of a machine address: scheme + lowercase host[:port], no path or trailing slash. */
export function normalizeMachineUrl(url: string): string {
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    return `${parsed.protocol}//${parsed.host}`.toLowerCase();
  } catch {
    return trimmed.replace(/\/+$/, "").toLowerCase();
  }
}

export type StoredMachineCredential = { credentialRef: string; remoteUrl: string };

/**
 * Re-adds paired machines whose list entry was lost while their secure
 * credential survived on disk (the machine list used to live only in
 * per-origin `localStorage`). One entry per machine address: an address
 * already in the list is skipped, and when the same address was paired
 * several times the last stored credential wins (`credentials` is in write
 * order). Unreferenced duplicates are left alone.
 */
export function restoreMachinesFromCredentials(
  config: WorkspaceConfig,
  credentials: ReadonlyArray<StoredMachineCredential>,
  now = Date.now(),
): { config: WorkspaceConfig; restored: Array<WorkspaceEntry> } {
  const referencedRefs = new Set(config.workspaces.flatMap((workspace) => workspace.credentialRef ?? []));
  const knownUrls = new Set(
    config.workspaces.filter((workspace) => workspace.mode === "remote").map((w) => normalizeMachineUrl(w.remoteUrl)),
  );

  const latestByUrl = new Map<string, StoredMachineCredential>();
  for (const credential of credentials) {
    if (!credential.remoteUrl || referencedRefs.has(credential.credentialRef)) {
      continue;
    }
    const url = normalizeMachineUrl(credential.remoteUrl);
    if (knownUrls.has(url)) {
      continue;
    }
    latestByUrl.delete(url);
    latestByUrl.set(url, credential);
  }

  const restored: Array<WorkspaceEntry> = [];
  for (const credential of latestByUrl.values()) {
    const remoteUrl = credential.remoteUrl.trim().replace(/\/+$/, "");
    let name = "Remote machine";
    try {
      name = new URL(remoteUrl).hostname || name;
    } catch {
      // keep the generic name
    }
    restored.push({
      id: generateWorkspaceId(),
      name,
      mode: "remote",
      remoteUrl,
      createdAt: now,
      credentialRef: credential.credentialRef,
      trustState: "paired",
    });
  }

  if (restored.length === 0) {
    return { config, restored };
  }
  return { config: { ...config, workspaces: [...config.workspaces, ...restored] }, restored };
}

export function subscribeWorkspaceConfig(callback: (config: WorkspaceConfig) => void): () => void {
  const eventTarget = unsafeCoerce<{
    addEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
    removeEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
  }>(globalThis);
  if (typeof eventTarget.addEventListener !== "function" || typeof eventTarget.removeEventListener !== "function") {
    return () => {};
  }

  const handleCustom = () => callback(readWorkspaceConfig());
  // Writes from other windows (Settings, another main window).
  const unsubscribeStorage = subscribePersistentStorage((key) => {
    if (key === null || key === WORKSPACE_CONFIG_STORAGE_KEY) {
      callback(readWorkspaceConfig());
    }
  });

  eventTarget.addEventListener(WORKSPACE_CONFIG_CHANGED_EVENT, handleCustom as EventListener);

  return () => {
    eventTarget.removeEventListener?.(WORKSPACE_CONFIG_CHANGED_EVENT, handleCustom as EventListener);
    unsubscribeStorage();
  };
}

export function notifyWorkspaceConfigChanged(): void {
  const eventTarget = unsafeCoerce<{ dispatchEvent?: (event: Event) => boolean }>(globalThis);
  if (typeof eventTarget.dispatchEvent !== "function") {
    return;
  }
  eventTarget.dispatchEvent(new CustomEvent(WORKSPACE_CONFIG_CHANGED_EVENT));
}

export function generateWorkspaceId(): string {
  return `ws-${crypto.randomUUID().slice(0, 8)}`;
}

export function buildRemoteWsUrl(url: string): string {
  const base = url.trim().replace(/\/$/, "");
  const protocol = base.startsWith("https://") ? "wss://" : "ws://";
  const host = base.replace(/^https?:\/\//, "");
  return `${protocol}${host}/api/v1/events`;
}
