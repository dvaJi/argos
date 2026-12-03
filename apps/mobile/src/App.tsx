import { useCallback, useEffect, useMemo, useState } from "react";
import { Appearance, View } from "nitro-ui-renderer";
import { ArgosClient } from "./lib/argos";
import { clearConnection, loadConnection, loadToken, type StoredConnection } from "./lib/storage";
import { Chat } from "./screens/Chat";
import { Onboarding } from "./screens/Onboarding";
import { colors } from "./ui/theme";

type Session = { connection: StoredConnection; token: string };

export function App() {
  // The prototype is dark-only; native inputs follow the forced scheme too.
  useEffect(() => Appearance.setColorScheme("dark"), []);

  // MMKV reads are synchronous; only the Keystore token needs an async load.
  const [storedConnection] = useState(loadConnection);
  const [session, setSession] = useState<Session | null | undefined>(storedConnection ? undefined : null);

  useEffect(() => {
    if (!storedConnection) return;
    loadToken()
      .then((token) => setSession(token ? { connection: storedConnection, token } : null))
      .catch(() => setSession(null));
  }, [storedConnection]);

  const client = useMemo(() => (session ? new ArgosClient(session.connection.origin, session.token) : null), [session]);

  const signOut = useCallback(
    async (revokeOnServer: boolean) => {
      if (revokeOnServer && session) {
        // Best effort: the session also expires server-side, and can be revoked from the server.
        fetch(`${session.connection.origin}/api/v1/sessions/${encodeURIComponent(session.connection.sessionId)}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${session.token}` },
        }).catch(() => {});
      }
      await clearConnection().catch(() => {});
      setSession(null);
    },
    [session],
  );

  if (session === undefined) return <View layout={{ flex: 1 }} style={{ background: colors.background }} />;
  if (!session || !client) return <Onboarding onPaired={(connection, token) => setSession({ connection, token })} />;
  return (
    <Chat
      client={client}
      connection={session.connection}
      onDisconnect={() => void signOut(true)}
      onRevoked={() => void signOut(false)}
    />
  );
}
