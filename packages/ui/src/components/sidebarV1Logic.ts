import type { UIAgent } from "#/stores/ui/agent";
import type { UISession } from "#/stores/ui/session";
import { formatAge } from "./threads/threadSidebarLogic";

/** Agent options shown in the v1 sidebar filter: every enabled agent plus any agent that owns a session. */
export function collectSidebarFilterAgents(agents: Array<UIAgent>, sessions: Array<UISession>): Array<UIAgent> {
  const agentIdsWithSessions = new Set<string>();
  for (const session of sessions) {
    if ((session.sessionKind ?? "regular") === "regular" && !session.isDraft && session.agentId) {
      agentIdsWithSessions.add(session.agentId);
    }
  }
  const byId = new Map<string, UIAgent>();
  for (const agent of agents) {
    if (agent.enabled || agentIdsWithSessions.has(agent.id)) {
      byId.set(agent.id, agent);
    }
  }
  for (const agentId of agentIdsWithSessions) {
    if (!agentId || byId.has(agentId)) {
      continue;
    }
    const known = agents.find((agent) => agent.id === agentId);
    byId.set(
      agentId,
      known ?? {
        id: agentId,
        name: agentId,
        type: agentId === "argos" ? "argos" : "acp",
        enabled: true,
      },
    );
  }
  return Array.from(byId.values());
}

/** Resolve an agent for a session; unknown ids fall back to a stable display-only agent. */
export function resolveSessionAgent(agents: Array<UIAgent>, agentId: string): UIAgent {
  const matched = agents.find((agent) => agent.id === agentId);
  if (matched) {
    return matched;
  }
  return {
    id: agentId,
    name: agentId || "Unknown agent",
    type: agentId === "argos" ? "argos" : "acp",
    enabled: true,
  };
}

/** `provider/model`, or the ACP model id when present. */
export function getSessionModelLabel(session: Pick<UISession, "providerId" | "modelId">): string | null {
  if (session.providerId === "acp") {
    return session.modelId || null;
  }
  if (session.providerId && session.modelId) {
    return `${session.providerId}/${session.modelId}`;
  }
  return session.modelId || session.providerId || null;
}

export function getSessionStatusLabel(status: UISession["status"]): string {
  switch (status) {
    case "working":
      return "Working";
    case "completed":
      return "Completed";
    case "error":
      return "Error";
    case "blocked":
      return "Pending approval";
    case "new_results":
      return "New results";
    default:
      return "Idle";
  }
}

export function formatLastActivity(updatedAt: number, now: number): string {
  const age = formatAge(updatedAt, now);
  return age === "now" ? "Just now" : `${age} ago`;
}
