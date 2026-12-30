import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { listAgents } from "./agents";
import type { AgentSummary } from "./agents";
import type { ArgosClient } from "./argos";
import { fetchProjects } from "./projects";
import type { Project } from "./projects";
import type { StoredConnection } from "./storage";
import { CHAT_EVENTS } from "./useArgosChat";

type ServerContextValue = {
  client: ArgosClient;
  connection: StoredConnection;
  agents: Array<AgentSummary>;
  /** Reloads agents; call after changing one. */
  refreshAgents: () => Promise<void>;
  /** The server's projects, pinned first, archived last. */
  projects: Array<Project>;
  /** False until the projects arrived once: an empty list means nothing before that. */
  projectsLoaded: boolean;
  /** Reloads projects; call after changing one. */
  refreshProjects: () => Promise<void>;
  onDisconnect: () => void;
};

/** New chats show up in project chat counts; bursts of session updates collapse into one reload. */
const PROJECTS_REFRESH_MS = 1500;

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
  const [projects, setProjects] = useState<Array<Project>>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);

  const refreshProjects = useCallback(async () => {
    try {
      setProjects(await fetchProjects(client));
      setProjectsLoaded(true);
    } catch (error) {
      console.error("[background] fetchProjects failed", error);
    }
  }, [client]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const offEvents = client.onEvent((name) => {
      if (name !== "sessions.updated") {
        return;
      }
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => void refreshProjects(), PROJECTS_REFRESH_MS);
    });
    return () => {
      if (timer) {
        clearTimeout(timer);
      }
      offEvents();
    };
  }, [client, refreshProjects]);

  const refreshAgents = useCallback(async () => {
    try {
      setAgents(await listAgents(client));
    } catch (error) {
      console.error("[background] listAgents failed", error);
    }
  }, [client]);

  useEffect(() => {
    const offStatus = client.onStatus((next) => {
      if (next === "online") {
        void refreshAgents();
        void refreshProjects();
      }
    });
    client.connect(CHAT_EVENTS);
    return () => {
      offStatus();
      client.close();
    };
  }, [client, refreshAgents, refreshProjects]);

  const value = useMemo(
    () => ({ client, connection, agents, projects, projectsLoaded, refreshAgents, refreshProjects, onDisconnect }),
    [client, connection, agents, projects, projectsLoaded, refreshAgents, refreshProjects, onDisconnect],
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
