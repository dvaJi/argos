// What a new chat starts with, and the `sessions.create` input made from the choices. The
// defaults follow the desktop's NewThreadPage (packages/ui).
import { ensureAcpDraft } from "./acpDraft";
import type { AcpDraft } from "./acpDraft";
import { fromAgentMode } from "./agentMode";
import type { AgentMode } from "./agentMode";
import { DEFAULT_AGENT_ID } from "./agents";
import type { AgentSummary, ModelRef } from "./agents";
import type { ArgosClient } from "./argos";
import { ArgosError } from "./errors";
import { copyAcpOptions, fetchModelGroups } from "./models";
import type { ModelChoice, ModelGroup } from "./models";
import type { Effort } from "./reasoning";
import { createWorktree, CURRENT_CHECKOUT, defaultWorktree, fetchGitInfo } from "./worktrees";
import type { Workspace } from "./worktrees";

type RouteClient = Pick<ArgosClient, "route">;

/** The choices a new chat starts with. */
export type NewChatOptions = {
  agent: AgentSummary | null;
  /** Folder on the server the chat works in; null for none. */
  projectDir: string | null;
  /** Null when the project's default (a new worktree) isn't worked out yet. */
  workspace: Workspace | null;
  /** Argos agents only, like the three below; null when not loaded yet. */
  model: ModelRef | null;
  projectModel: ModelRef | null;
  mode: AgentMode;
  defaults: AgentDefaults | null;
};

/** An Argos agent's settings that its new chats start with. */
export type AgentDefaults = { disabledTools: Array<string>; subagentEnabled: boolean; model: ModelRef | null };

type AgentConfig = {
  disabledAgentTools?: Array<string>;
  subagentEnabled?: boolean;
  defaultModelPreset?: { providerId?: string; modelId?: string } | null;
};

/** The daemon applies the rest of the agent's settings itself; these three come from the client. */
export async function fetchAgentDefaults(client: RouteClient, agentId: string): Promise<AgentDefaults> {
  const { config } = await client.route<{ config: AgentConfig }>("config.resolveArgosAgentConfig", { agentId });
  const preset = config.defaultModelPreset;
  return {
    disabledTools: config.disabledAgentTools ?? [],
    subagentEnabled: config.subagentEnabled === true,
    model: preset?.providerId && preset.modelId ? { providerId: preset.providerId, modelId: preset.modelId } : null,
  };
}

/** The first candidate that is enabled on the server, else the first enabled model. */
export function pickModel(
  groups: Array<ModelGroup>,
  candidates: Array<ModelRef | null | undefined>,
): ModelChoice | null {
  const enabled = groups.flatMap((group) => group.models);
  for (const candidate of candidates) {
    const match = enabled.find(
      (model) => model.providerId === candidate?.providerId && model.modelId === candidate.modelId,
    );
    if (match) {
      return match;
    }
  }
  return enabled[0] ?? null;
}

/**
 * The model a new chat uses when none is picked: the project's default, the agent's, the
 * server's preferred one, then its default. Null when the server has no enabled model.
 */
export async function fetchDefaultModel(
  client: RouteClient,
  projectModel: ModelRef | null,
  agentModel: ModelRef | null,
): Promise<ModelChoice | null> {
  const [groups, { values }] = await Promise.all([
    fetchModelGroups(client),
    client.route<{ values: { preferredModel?: ModelRef; defaultModel?: ModelRef } }>("config.getEntries", {
      keys: ["preferredModel", "defaultModel"],
    }),
  ]);
  return pickModel(groups, [projectModel, agentModel, values.preferredModel, values.defaultModel]);
}

/** The folder the chat runs in, once a new worktree (if any) exists. */
export function workingDir(projectDir: string | null, workspace: Workspace): string | null {
  return projectDir && workspace.kind === "existing" ? workspace.path : projectDir;
}

function createSessionInput(
  { agent, mode }: NewChatOptions,
  projectDir: string | null,
  model: ModelRef,
  defaults: AgentDefaults | null,
  effort: Effort | null,
): Record<string, unknown> {
  const base = {
    agentId: agent?.id ?? DEFAULT_AGENT_ID,
    message: "",
    providerId: model.providerId,
    modelId: model.modelId,
    ...(projectDir && { projectDir }),
  };
  if (agent?.type === "acp") {
    return base;
  }
  return {
    ...base,
    ...fromAgentMode(mode),
    ...(defaults && { disabledAgentTools: defaults.disabledTools, subagentEnabled: defaults.subagentEnabled }),
    ...(effort && { generationSettings: { reasoningEffort: effort } }),
  };
}

/**
 * Creates what a new chat runs in and resolves with its session id: the worktree when one was
 * asked for, then the session. An ACP chat runs in its draft session (see `ensureAcpDraft`),
 * whose options the user may have changed already; a new worktree needs its own draft, so those
 * options are copied over. `onWorktree` fires as soon as a worktree exists, so a failure after
 * that doesn't lose it. `effort` is only a level the user picked; null leaves the model's default.
 */
export async function openNewChat(
  client: RouteClient,
  options: NewChatOptions,
  draft: AcpDraft | null,
  effort: Effort | null,
  onWorktree: (worktree: Workspace) => void = () => undefined,
): Promise<string> {
  const { agent, projectDir } = options;
  let workspace = options.workspace;
  if (!workspace) {
    const git = projectDir ? await fetchGitInfo(client, projectDir) : null;
    workspace = (git && defaultWorktree(git)) ?? CURRENT_CHECKOUT;
  }
  const isNewWorktree = projectDir !== null && workspace.kind === "new";
  if (projectDir && workspace.kind === "new") {
    workspace = await createWorktree(client, projectDir, workspace);
    onWorktree(workspace);
  }
  const folder = workingDir(projectDir, workspace);

  if (agent?.type === "acp") {
    if (draft && !isNewWorktree) {
      return draft.sessionId;
    }
    if (draft && folder) {
      const moved = await ensureAcpDraft(client, agent.id, folder);
      if (!moved) {
        throw new ArgosError("draft_failed", `Couldn't start ${agent.name} in the new worktree. Try again.`);
      }
      await copyAcpOptions(client, draft.sessionId, moved.sessionId);
      return moved.sessionId;
    }
    return createSession(
      client,
      createSessionInput(options, folder, { providerId: "acp", modelId: agent.id }, null, null),
    );
  }

  const defaults = options.defaults ?? (await fetchAgentDefaults(client, agent?.id ?? DEFAULT_AGENT_ID));
  const model = options.model ?? (await fetchDefaultModel(client, options.projectModel, defaults.model));
  if (!model) {
    throw new ArgosError("no_model", "Your Argos server has no model set up yet. Add a provider in Argos settings.");
  }
  return createSession(client, createSessionInput(options, folder, model, defaults, effort));
}

async function createSession(client: RouteClient, input: Record<string, unknown>): Promise<string> {
  const { session } = await client.route<{ session: { id: string } }>("sessions.create", input);
  return session.id;
}
