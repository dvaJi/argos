import { describe, expect, test } from "bun:test";
import { ArgosError } from "./errors";
import { openNewChat, pickModel } from "./newChat";
import type { NewChatOptions } from "./newChat";
import { buildProjects } from "./projects";
import { activeEffort, effortLevels, fetchModelTraits } from "./reasoning";
import { createWorktree, CURRENT_CHECKOUT, defaultWorktree, workspaceLabel, worktreeFrom } from "./worktrees";
import type { GitBranch, Workspace } from "./worktrees";

type Handler = (input: any) => unknown;

/** A fake daemon: answers from `handlers`, and records every call. */
function fakeClient(handlers: Record<string, Handler>) {
  const calls: Array<{ name: string; input: any }> = [];
  const route = async (name: string, input: unknown = {}) => {
    calls.push({ name, input });
    const handler = handlers[name];
    if (!handler) {
      throw new Error(`Unexpected route: ${name}`);
    }
    return handler(input) as never;
  };
  return { client: { route }, calls, called: (name: string) => calls.filter((call) => call.name === name) };
}

const argos = { id: "coder", name: "Coder", type: "argos" as const, description: null };
const claude = { id: "claude", name: "Claude Code", type: "acp" as const, description: null };
const base: NewChatOptions = {
  agent: argos,
  projectDir: "/repo",
  workspace: CURRENT_CHECKOUT,
  model: { providerId: "p", modelId: "m" },
  projectModel: null,
  mode: "auto",
  defaults: { disabledTools: ["bash"], subagentEnabled: false, model: null },
};
const branch = (name: string, extra: Partial<GitBranch> = {}): GitBranch => ({
  name,
  kind: name.startsWith("origin/") ? "remote" : "local",
  isDefault: false,
  isHead: false,
  ...extra,
});
const git: Record<string, Handler> = {
  "workspace.register": () => ({ registered: true }),
  "workspace.gitListBranches": () => ({ isRepo: true, branches: [branch("origin/main", { isDefault: true })] }),
  "workspace.gitListWorktrees": () => ({ worktrees: [] }),
  "workspace.gitCreateWorktree": ({ branchName }) => ({ worktree: { worktreePath: "/wt/one", branch: branchName } }),
};

describe("reasoning effort", () => {
  test("uses the model's levels, in order, and its default", () => {
    const levels = effortLevels({
      supportsReasoning: true,
      reasoningPortrait: {
        supported: true,
        mode: "effort",
        effort: "high",
        effortOptions: ["max", "high", "low", "?"],
      },
    });
    expect(levels).toEqual({ levels: ["low", "high", "max"], defaultLevel: "high" });
  });

  test("falls back to the common levels, and to none for a model without reasoning", () => {
    expect(effortLevels({ reasoningPortrait: { mode: "effort", effort: "low" } })?.levels).toEqual([
      "minimal",
      "low",
      "medium",
      "high",
    ]);
    expect(effortLevels({ supportsReasoning: true, reasoningPortrait: null })?.defaultLevel).toBe("medium");
    expect(effortLevels({ supportsReasoning: false, reasoningPortrait: null })).toBeNull();
    expect(effortLevels({ reasoningPortrait: { mode: "budget", effort: "high" } })).toBeNull();
  });

  test("trusts the model's own flag when the server's capability lookup knows nothing", async () => {
    const levelsFor = async (modelId: string, config: Record<string, unknown> = {}) => {
      const { client } = fakeClient({
        "models.getCapabilities": () => ({ capabilities: { supportsReasoning: false, reasoningPortrait: null } }),
        "providers.listModels": () => ({
          providerModels: [{ id: "thinker", reasoning: true }],
          customModels: [{ id: "mine", reasoning: false }],
        }),
        "models.getConfig": () => ({ config }),
      });
      return (await fetchModelTraits(client, { providerId: "p", modelId })).levels?.levels ?? null;
    };
    expect(await levelsFor("thinker")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(await levelsFor("mine")).toBeNull();
    expect(await levelsFor("mine", { isUserDefined: true, reasoning: true })).toHaveLength(5);
  });

  test("keeps the capability levels when the provider's models can't be listed", async () => {
    const { client } = fakeClient({
      "models.getCapabilities": () => ({
        capabilities: { supportsReasoning: true, reasoningPortrait: { mode: "effort", effortOptions: ["low"] } },
      }),
    });
    const traits = await fetchModelTraits(client, { providerId: "p", modelId: "m" });
    expect(traits).toEqual({ name: null, levels: { levels: ["low"], defaultLevel: "low" } });
  });

  test("a pick the new model doesn't take gives way to its default", () => {
    const levels = { levels: ["low" as const, "high" as const], defaultLevel: "low" as const };
    expect(activeEffort(levels, "high")).toBe("high");
    expect(activeEffort(levels, "max")).toBe("low");
    expect(activeEffort(levels, null)).toBe("low");
  });
});

describe("default model", () => {
  const groups = [
    {
      providerId: "p",
      providerName: "P",
      models: ["a", "b"].map((modelId) => ({ providerId: "p", modelId, name: modelId.toUpperCase() })),
    },
  ];

  test("is the first candidate still enabled, else the first enabled model", () => {
    expect(
      pickModel(groups, [null, { providerId: "p", modelId: "gone" }, { providerId: "p", modelId: "b" }])?.name,
    ).toBe("B");
    expect(pickModel(groups, [undefined])?.name).toBe("A");
    expect(pickModel([], [{ providerId: "p", modelId: "a" }])).toBeNull();
  });

  test("a project's model and workspace defaults are read from its settings", () => {
    const settings = { key: "/repo", path: "/repo", name: null, pinnedAt: null, archivedAt: null, updatedAt: 1 };
    const model = { providerId: "p", modelId: "a" };
    const [project] = buildProjects(
      [{ path: "/repo", lastAccessedAt: 1 }],
      [{ ...settings, defaultModel: model, defaultWorkspace: "worktree" }],
      [],
    );
    expect(project).toMatchObject({ defaultModel: model, startsInWorktree: true });
  });
});

describe("worktrees", () => {
  test("start from origin's default branch, then any origin branch, then the local default", () => {
    const from = (...branches: Array<GitBranch>) => {
      const workspace = defaultWorktree({ branches, worktrees: [] });
      return workspace && workspaceLabel(workspace);
    };
    const main = branch("main", { isDefault: true });
    expect(from(main, branch("origin/dev"), branch("origin/main", { isDefault: true }))).toBe(
      "New worktree · origin/main",
    );
    expect(from(main, branch("origin/dev"))).toBe("New worktree · origin/dev");
    expect(from(branch("topic"), main)).toBe("New worktree · main");
    expect(from(branch("topic"))).toBeNull();
  });

  test("a dropped request waits for that branch's checkout to be ready", async () => {
    let polls = 0;
    const { client, called } = fakeClient({
      ...git,
      "workspace.gitCreateWorktree": () => {
        throw new ArgosError("endpoint_unreachable", "dropped");
      },
      "workspace.gitListWorktrees": () => {
        polls += 1;
        // Someone else's worktree first; ours is listed from the second look.
        const ours = { path: "/wt/mine", branch: "mine", isManaged: true };
        return { worktrees: [{ path: "/wt/other", branch: "other", isManaged: true }, ...(polls > 1 ? [ours] : [])] };
      },
      // Not registered yet (still checking out) until the third look.
      "workspace.gitListBranches": () => ({ isRepo: polls > 2, branches: [] }),
    });
    const workspace = worktreeFrom("origin/main", "mine") as Extract<Workspace, { kind: "new" }>;
    const created = await createWorktree(client, "/repo", workspace, async () => undefined);
    expect(created).toEqual({ kind: "existing", path: "/wt/mine", branch: "mine" });
    expect(polls).toBe(3);
    expect(called("workspace.gitCreateWorktree")).toHaveLength(1);
  });

  test("a refusal from git is an error, not something to wait for", async () => {
    const { client } = fakeClient({
      ...git,
      "workspace.gitCreateWorktree": () => {
        throw new ArgosError("dispatch_error", "Branch not found: main");
      },
    });
    const workspace = worktreeFrom("main") as Extract<Workspace, { kind: "new" }>;
    expect(createWorktree(client, "/repo", workspace, async () => undefined)).rejects.toThrow("Branch not found");
  });
});

describe("starting a new chat", () => {
  const sessions = { "sessions.create": () => ({ session: { id: "s1" } }) };

  test("sends the mode, the picked effort and the agent's own limits", async () => {
    const { client, called } = fakeClient(sessions);
    expect(await openNewChat(client, { ...base, mode: "plan" }, null, "high")).toBe("s1");
    expect(called("sessions.create")[0]?.input).toEqual({
      agentId: "coder",
      message: "",
      providerId: "p",
      modelId: "m",
      projectDir: "/repo",
      planMode: true,
      manualApproval: false,
      permissionMode: "default",
      disabledAgentTools: ["bash"],
      subagentEnabled: false,
      generationSettings: { reasoningEffort: "high" },
    });
  });

  test("loads the agent's settings when the screen hasn't yet, and fails rather than skip them", async () => {
    const { client, called } = fakeClient({
      ...sessions,
      "config.resolveArgosAgentConfig": () => ({ config: { disabledAgentTools: ["write"], subagentEnabled: true } }),
    });
    await openNewChat(client, { ...base, defaults: null }, null, null);
    expect(called("sessions.create")[0]?.input).toMatchObject({ disabledAgentTools: ["write"], subagentEnabled: true });

    const broken = fakeClient(sessions);
    expect(openNewChat(broken.client, { ...base, defaults: null }, null, null)).rejects.toThrow(
      "resolveArgosAgentConfig",
    );
    expect(broken.called("sessions.create")).toEqual([]);
  });

  test("runs in the new worktree, and reports it even when the chat then fails to start", async () => {
    const workspace = worktreeFrom("origin/main", "topic");
    const ok = fakeClient({ ...sessions, ...git });
    await openNewChat(ok.client, { ...base, workspace }, null, null);
    expect(ok.called("workspace.gitCreateWorktree")[0]?.input).toEqual({
      workspacePath: "/repo",
      baseBranch: "main",
      fromRemote: true,
      branchName: "topic",
    });
    expect(ok.called("sessions.create")[0]?.input.projectDir).toBe("/wt/one");

    const kept: Array<Workspace> = [];
    const { client } = fakeClient(git);
    const failure = await openNewChat(client, { ...base, workspace }, null, null, (created) =>
      kept.push(created),
    ).catch((error: unknown) => error);
    expect(String(failure)).toContain("sessions.create");
    expect(kept).toEqual([{ kind: "existing", path: "/wt/one", branch: "topic" }]);
  });

  test("works out a project's worktree default when sent before it loaded", async () => {
    const { client, called } = fakeClient({ ...sessions, ...git });
    await openNewChat(client, { ...base, workspace: null }, null, null);
    expect(called("workspace.gitCreateWorktree")).toHaveLength(1);
    expect(called("sessions.create")[0]?.input.projectDir).toBe("/wt/one");
  });

  test("an ACP chat runs in its draft; a new worktree gets its own with the same options", async () => {
    const draft = { sessionId: "draft", agentId: "claude", projectDir: "/repo" };
    const plain = fakeClient({});
    expect(await openNewChat(plain.client, { ...base, agent: claude }, draft, null)).toBe("draft");

    const option = (currentValue: string, values = ["default", "plan"]) => ({
      id: "mode",
      label: "Mode",
      type: "select",
      currentValue,
      options: values.map((value) => ({ value, label: value })),
    });
    const moved = fakeClient({
      ...git,
      "sessions.ensureAcpDraft": () => ({ session: { id: "moved" }, isolated: true }),
      "sessions.getAcpSessionConfigOptions": ({ sessionId }) => ({
        state: { options: [option(sessionId === "draft" ? "plan" : "default")] },
      }),
      "sessions.setAcpSessionConfigOption": () => ({ state: { options: [option("plan")] } }),
    });
    const choices = { ...base, agent: claude, workspace: worktreeFrom("origin/main") };
    expect(await openNewChat(moved.client, choices, draft, null)).toBe("moved");
    expect(moved.called("sessions.ensureAcpDraft")[0]?.input).toMatchObject({ projectDir: "/wt/one" });
    expect(moved.called("sessions.setAcpSessionConfigOption")[0]?.input).toEqual({
      sessionId: "moved",
      configId: "mode",
      value: "plan",
    });
  });
});
