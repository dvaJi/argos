import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { listAgents } from "./agents";
import type { AgentSummary } from "./agents";
import type { ArgosClient } from "./argos";
import type { StoredConnection } from "./storage";
import { CHAT_EVENTS } from "./useArgosChat";

type ServerContextValue = {
  client: ArgosClient;
  connection: StoredConnection;
  agents: Array<AgentSummary>;
  onDisconnect: () => void;
};

const ServerContext = createContext<ServerContextValue | null>(null);

/**
 * One event socket per paired server, shared by every screen. Screens only subscribe;
 * navigating between them never closes the connection.
 */
export function ServerProvider({
  client,
  connection,
  onDisconnect,
  children,
}: {
  client: ArgosClient;
  connection: StoredConnection;
  onDisconnect: () => void;
  children: ReactNode;
}) {
  const [agents, setAgents] = useState<Array<AgentSummary>>([]);

  useEffect(() => {
    const load = () => {
      listAgents(client)
        .then(setAgents)
        .catch((error: unknown) => console.error("[background] listAgents failed", error));
    };
    const offStatus = client.onStatus((next) => {
      if (next === "online") {
        load();
      }
    });
    client.connect(CHAT_EVENTS);
    return () => {
      offStatus();
      client.close();
    };
  }, [client]);

  const value = useMemo(
    () => ({ client, connection, agents, onDisconnect }),
    [client, connection, agents, onDisconnect],
  );
  return <ServerContext value={value}>{children}</ServerContext>;
}

export function useServer(): ServerContextValue {
  const value = useContext(ServerContext);
  if (!value) {
    throw new Error("useServer must be used inside ServerProvider.");
  }
  return value;
}
