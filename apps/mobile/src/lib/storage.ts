import Keychain, { ACCESSIBLE } from "nitro-keychain";
import { MMKV } from "nitro-mmkv";

// Non-secret state lives in MMKV; the session token lives in the Android
// Keystore / iOS Keychain via nitro-keychain.

export type StoredConnection = {
  origin: string;
  sessionId: string;
  serverName: string;
  environmentId: string;
  pairedAt: number;
};

const store = new MMKV({ id: "argos" });
const KEYCHAIN_SERVICE = "argos.session";
const CONNECTION_KEY = "connection";

const TERMINAL_FONT_SIZE_KEY = "terminal.fontSize";

/** The terminal's text size, as last pinched; undefined before the first pinch. */
export function loadTerminalFontSize(): number | undefined {
  return store.getNumber(TERMINAL_FONT_SIZE_KEY);
}

export function saveTerminalFontSize(size: number): void {
  store.set(TERMINAL_FONT_SIZE_KEY, size);
}

/** IDs of the shells this phone started on a server, so it never adopts another client's shell. */
export function loadTerminalShells(server: string): Array<string> {
  const raw = store.getString(`terminal.shells.${server}`);
  if (!raw) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function saveTerminalShells(server: string, ids: Array<string>): void {
  store.set(`terminal.shells.${server}`, JSON.stringify(ids));
}

export function loadConnection(): StoredConnection | null {
  const raw = store.getString(CONNECTION_KEY);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as StoredConnection;
  } catch {
    return null;
  }
}

export async function loadToken(): Promise<string | null> {
  const credentials = await Keychain.getGenericPassword({ service: KEYCHAIN_SERVICE });
  return credentials ? credentials.password : null;
}

export async function saveConnection(connection: StoredConnection, token: string): Promise<void> {
  await Keychain.setGenericPassword(connection.sessionId, token, {
    service: KEYCHAIN_SERVICE,
    accessible: ACCESSIBLE.AFTER_FIRST_UNLOCK,
  });
  store.set(CONNECTION_KEY, JSON.stringify(connection));
}

export async function clearConnection(): Promise<void> {
  store.remove(CONNECTION_KEY);
  await Keychain.resetGenericPassword({ service: KEYCHAIN_SERVICE });
}
