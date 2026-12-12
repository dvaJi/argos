import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { AgentMode } from "./agentMode";
import { DEFAULT_AGENT_ID } from "./agents";
import type { AgentSummary, ModelRef } from "./agents";
import type { ArgosClient } from "./argos";
import type { ModelChoice } from "./models";
import { fetchAgentDefaults, fetchDefaultModel } from "./newChat";
import type { AgentDefaults, NewChatOptions } from "./newChat";
import { projectKey } from "./projects";
import type { Project } from "./projects";
import { CURRENT_CHECKOUT, defaultWorktree, fetchGitInfo } from "./worktrees";
import type { GitInfo, Workspace } from "./worktrees";

type Loaded<T> = { key: string; value: T };

/** The agent's settings and the model its new chats start with; null while loading or for ACP agents. */
function useChatDefaults(client: ArgosClient, enabled: boolean, agentId: string, projectDefault: ModelRef | null) {
  const [defaultsFor, setDefaultsFor] = useState<Loaded<{ agent: AgentDefaults; model: ModelChoice | null }> | null>(
    null,
  );
  const projectProvider = projectDefault?.providerId ?? null;
  const projectModelId = projectDefault?.modelId ?? null;
  const projectModel = useMemo(
    () => (projectProvider && projectModelId ? { providerId: projectProvider, modelId: projectModelId } : null),
    [projectProvider, projectModelId],
  );

  const defaultsKey = `${agentId}\u0000${projectProvider}\u0000${projectModelId}`;
  useEffect(() => {
    if (!enabled) {
      return;
    }
    let cancelled = false;
    fetchAgentDefaults(client, agentId)
      .then(async (defaults) => ({
        agent: defaults,
        model: await fetchDefaultModel(client, projectModel, defaults.model),
      }))
      .then((value) => {
        if (!cancelled) {
          setDefaultsFor({ key: defaultsKey, value });
        }
      })
      .catch((error: unknown) => console.warn("[chat] loading new chat defaults failed", error));
    return () => {
      cancelled = true;
    };
  }, [client, enabled, agentId, projectModel, defaultsKey]);
  const defaults = defaultsFor?.key === defaultsKey ? defaultsFor.value : null;
  return { defaults, projectModel };
}

/** The project's git state, and where the chat works: the user's pick, else the project's default. */
function useWorkspace(client: ArgosClient, enabled: boolean, projectDir: string | null, startsInWorktree: boolean) {
  const [gitFor, setGitFor] = useState<Loaded<GitInfo | null> | null>(null);
  const [workspaceFor, setWorkspaceFor] = useState<Loaded<Workspace> | null>(null);

  useEffect(() => {
    if (!enabled || !projectDir) {
      return;
    }
    let cancelled = false;
    fetchGitInfo(client, projectDir)
      .then((value) => {
        if (!cancelled) {
          setGitFor({ key: projectDir, value });
        }
      })
      .catch((error: unknown) => console.warn("[chat] fetchGitInfo failed", error));
    return () => {
      cancelled = true;
    };
  }, [client, enabled, projectDir]);
  const git = gitFor && gitFor.key === projectDir ? gitFor.value : null;
  const gitLoaded = gitFor !== null && gitFor.key === projectDir;

  const pickedWorkspace = workspaceFor && workspaceFor.key === projectDir ? workspaceFor.value : null;
  const workspace = useMemo<Workspace | null>(() => {
    if (pickedWorkspace) {
      return pickedWorkspace;
    }
    if (!startsInWorktree) {
      return CURRENT_CHECKOUT;
    }
    return gitLoaded ? ((git && defaultWorktree(git)) ?? CURRENT_CHECKOUT) : null;
  }, [pickedWorkspace, startsInWorktree, gitLoaded, git]);

  const setWorkspace = useCallback(
    (value: Workspace) => {
      if (projectDir) {
        setWorkspaceFor({ key: projectDir, value });
      }
    },
    [projectDir],
  );
  return { git, workspace, setWorkspace };
}

/**
 * A new chat's choices and what they default to: the agent's settings and model, and the
 * project's git state. Loaded values are stored with the key they were requested for, so an
 * answer for a replaced agent or project is never read. `active` is false for a chat that
 * already exists, which needs none of this.
 */
export function useNewChat(
  client: ArgosClient,
  {
    active,
    agents,
    projects,
    initialProjectDir,
    pickedModel,
  }: {
    active: boolean;
    agents: Array<AgentSummary>;
    projects: Array<Project>;
    initialProjectDir: string | null;
    pickedModel: ModelRef | null;
  },
) {
  const [agentId, setAgentId] = useState(DEFAULT_AGENT_ID);
  const [projectDir, setProjectDir] = useState(initialProjectDir);
  const [mode, setMode] = useState<AgentMode>("auto");

  const agent = agents.find((candidate) => candidate.id === agentId) ?? null;
  const isAcp = agent?.type === "acp";
  const project = projectDir ? projects.find((candidate) => candidate.key === projectKey(projectDir)) : undefined;
  const ready = useSyncExternalStore(client.subscribeStatus, client.getStatus) === "online" && active;
  const { defaults, projectModel } = useChatDefaults(client, ready && !isAcp, agentId, project?.defaultModel ?? null);
  const { git, workspace, setWorkspace } = useWorkspace(client, ready, projectDir, project?.startsInWorktree === true);

  const agentDefaults = defaults?.agent ?? null;
  const model: ModelRef | null = pickedModel ?? defaults?.model ?? null;
  const options = useMemo<NewChatOptions>(
    () => ({ agent, projectDir, workspace, model, projectModel, mode, defaults: agentDefaults }),
    [agent, projectDir, workspace, model, projectModel, mode, agentDefaults],
  );

  return {
    agent,
    agentId,
    setAgentId,
    projectDir,
    setProjectDir,
    mode,
    setMode,
    git,
    workspace,
    setWorkspace,
    /** The model the chat starts with unless one is picked; null while loading or without any. */
    defaultModel: defaults?.model ?? null,
    noModel: defaults !== null && defaults.model === null,
    options,
  };
}
