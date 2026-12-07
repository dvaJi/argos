// How much an agent may do on its own, and the plan it proposes in Plan mode.
//   - Argos agents: four modes stored as session flags (plan, manual approval, full access),
//     mapped the same way as the desktop composer.
//   - ACP agents (Claude Code, Codex, …): the agent's own "mode" config option, if it has one.
import type { ArgosClient } from "./argos";
import { fetchAcpOptions, findAcpSelectOption, setAcpOption } from "./models";
import type { AcpModelOption } from "./models";

export type AgentMode = "plan" | "manual" | "auto" | "bypass";

type ModeFlags = { planMode: boolean; manualApproval: boolean; permissionMode: "default" | "full_access" };

export const AGENT_MODES: Array<{ value: AgentMode; label: string; description: string }> = [
  { value: "plan", label: "Plan", description: "Read-only. The agent proposes a plan and waits for your approval." },
  { value: "manual", label: "Manual", description: "Ask before every edit and command. Reading is free." },
  {
    value: "auto",
    label: "Auto",
    description: "Work freely. Ask only for risky actions and writes outside the project.",
  },
  { value: "bypass", label: "Bypass", description: "Run commands and edits without asking." },
];

/** Plan > Bypass > Manual > Auto, from the stored flags (the desktop's order). */
export function toAgentMode(flags: Partial<ModeFlags>): AgentMode {
  if (flags.planMode) {
    return "plan";
  }
  if (flags.permissionMode === "full_access") {
    return "bypass";
  }
  return flags.manualApproval ? "manual" : "auto";
}

export function fromAgentMode(mode: AgentMode): ModeFlags {
  return {
    planMode: mode === "plan",
    manualApproval: mode === "manual",
    permissionMode: mode === "bypass" ? "full_access" : "default",
  };
}

export async function fetchAgentMode(client: ArgosClient, sessionId: string): Promise<AgentMode> {
  return toAgentMode(await client.route<ModeFlags>("sessions.getAgentMode", { sessionId }));
}

export async function setAgentMode(client: ArgosClient, sessionId: string, mode: AgentMode): Promise<void> {
  await client.route("sessions.setAgentMode", { sessionId, ...fromAgentMode(mode) });
}

/** The ACP agent's mode option (e.g. Claude Code's "Accept edits", "Plan mode"); null when it has none. */
export async function fetchAcpModeOption(client: ArgosClient, sessionId: string): Promise<AcpModelOption | null> {
  return findAcpSelectOption(await fetchAcpOptions(client, sessionId), "mode");
}

export async function setAcpMode(
  client: ArgosClient,
  sessionId: string,
  option: AcpModelOption,
  value: string,
): Promise<AcpModelOption | null> {
  return findAcpSelectOption(await setAcpOption(client, sessionId, option.configId, value), "mode");
}

// Plans.

export type SessionPlan = {
  objective: string;
  steps: Array<string>;
  files: Array<string>;
  risks: Array<string>;
  verification: Array<string>;
  revision: number;
  approvedAt?: string | null;
};

export async function fetchPlan(client: ArgosClient, sessionId: string): Promise<SessionPlan | null> {
  const { plan } = await client.route<{ plan: SessionPlan | null }>("sessions.getPlan", { sessionId });
  return plan;
}

/** Approves the plan and leaves Plan mode: "auto" works freely, "manual" asks before each change. */
export async function approvePlan(client: ArgosClient, sessionId: string, mode: "auto" | "manual"): Promise<void> {
  await client.route("sessions.approvePlan", { sessionId, mode });
}

/**
 * What the plan card shows: awaiting approval while the chat is in Plan mode and not
 * working on a revision; otherwise nothing (the approved plan stays in the chat).
 */
export function planCardState(
  plan: SessionPlan | null,
  mode: AgentMode | null,
  busy: boolean,
): "pending" | "revising" | null {
  if (!plan || mode !== "plan") {
    return null;
  }
  return busy ? "revising" : "pending";
}
