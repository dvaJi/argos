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
const CHAT_SESSION_KEY = "chatSessionId";

export function loadConnection(): StoredConnection | null {
  const raw = store.getString(CONNECTION_KEY);
  if (!raw) return null;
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
  store.remove(CHAT_SESSION_KEY);
}

export async function clearConnection(): Promise<void> {
  store.remove(CONNECTION_KEY);
  store.remove(CHAT_SESSION_KEY);
  await Keychain.resetGenericPassword({ service: KEYCHAIN_SERVICE });
}

export function loadChatSessionId(): string | null {
  return store.getString(CHAT_SESSION_KEY) ?? null;
}

export function saveChatSessionId(sessionId: string | null): void {
  if (sessionId) store.set(CHAT_SESSION_KEY, sessionId);
  else store.remove(CHAT_SESSION_KEY);
}
