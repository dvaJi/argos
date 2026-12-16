import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UISession } from "#/stores/ui/session";

/**
 * v1 sidebar regression guard (docs/issues/sidebar-v1-all-agents): sessions from
 * every agent are listed by default, and the toolbar filters by agent without
 * changing the globally selected agent.
 */

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn<() => void>() }));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));
vi.mock("#api/DeviceClient", () => ({
  createDeviceClient: () => ({ getDeviceInfo: async () => ({ platform: "linux" }) }),
}));
vi.mock("#/stores/ui/agent", async () => {
  const { Store } = await import("@tanstack/store");
  const { useSelector } = await import("@tanstack/react-store");
  const agentStore = new Store({
    agents: [
      { id: "argos", name: "Argos", type: "argos" as const, enabled: true },
      { id: "claude", name: "Claude Code", type: "acp" as const, enabled: true },
    ],
    selectedAgentId: "claude" as string | null,
  });
  return {
    agentStore,
    useAgentStore: () => ({
      ...useSelector(agentStore),
      enabledAgents: useSelector(agentStore).agents.filter((agent) => agent.enabled),
    }),
  };
});
vi.mock("#/stores/ui/session", async () => {
  const { Store } = await import("@tanstack/store");
  const { useSelector } = await import("@tanstack/react-store");
  const groupByProject = (sessions: Array<UISession>) => {
    const groups = new Map<string, Array<UISession>>();
    for (const session of sessions) {
      const id = session.projectDir || "__no_project__";
      groups.set(id, [...(groups.get(id) ?? []), session]);
    }
    return Array.from(groups.entries()).map(([id, groupSessions]) => ({
      id,
      label: id.split("/").pop() || "No project",
      sessions: groupSessions,
    }));
  };
  const visible = (sessions: Array<UISession>, agentId: string | null) =>
    sessions.filter(
      (session) =>
        (session.sessionKind ?? "regular") === "regular" &&
        !session.isDraft &&
        (agentId === null || session.agentId === agentId),
    );
  const sessionStore = new Store({
    sessions: [
      {
        id: "argos-session",
        title: "Argos task",
        agentId: "argos",
        status: "none" as const,
        projectDir: "/repo",
        isPinned: false,
        isDraft: false,
        sessionKind: "regular" as const,
        parentSessionId: null,
        subagentEnabled: false,
        subagentMeta: null,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "claude-session",
        title: "Claude task",
        agentId: "claude",
        status: "working" as const,
        projectDir: "/repo",
        isPinned: false,
        isDraft: false,
        sessionKind: "regular" as const,
        parentSessionId: null,
        subagentEnabled: false,
        subagentMeta: null,
        createdAt: 1,
        updatedAt: 1,
        providerId: "anthropic",
        modelId: "claude-sonnet",
      },
    ] as Array<UISession>,
    groupMode: "project" as const,
    activeSessionId: null as string | null,
    hasLoadedInitialPage: true,
    loading: false,
    loadingMore: false,
    hasMore: false,
  });
  return {
    sessionStore,
    useSessionStore: () => {
      const state = useSelector(sessionStore);
      return {
        ...state,
        getPinnedSessions: (agentId: string | null) =>
          visible(state.sessions, agentId).filter((session) => session.isPinned),
        getFilteredGroups: (agentId: string | null) =>
          groupByProject(visible(state.sessions, agentId).filter((session) => !session.isPinned)),
        toggleGroupMode: async () => undefined,
        selectSession: async () => undefined,
        startNewConversation: async () => undefined,
        loadNextPage: async () => undefined,
        deleteSession: async () => undefined,
        toggleSessionPinned: async () => undefined,
      };
    },
  };
});
vi.mock("#/stores/ui/sidebar", async () => {
  const { Store } = await import("@tanstack/store");
  const { useSelector } = await import("@tanstack/react-store");
  const sidebarStore = new Store({ collapsed: false });
  return {
    useSidebarStore: () => ({
      ...useSelector(sidebarStore),
      toggleSidebar: () => undefined,
      setCollapsed: () => undefined,
    }),
  };
});
vi.mock("#/stores/ui/spotlight", () => ({
  useSpotlightStore: () => ({ open: false, toggleSpotlight: () => undefined }),
}));
vi.mock("#/stores/theme", async () => {
  const { Store } = await import("@tanstack/store");
  const { useSelector } = await import("@tanstack/react-store");
  const themeStore = new Store({ isDark: false, themeMode: "system" as const });
  return {
    themeStore,
    useThemeStore: () => ({ ...useSelector(themeStore), cycleTheme: () => undefined }),
  };
});
vi.mock("#/stores/ui/threadSidebar", () => ({
  useThreadSidebarStore: () => ({ enabled: false }),
  notifySessionDeleted: () => undefined,
}));
vi.mock("./threads/useLifecycleSweep", () => ({ useLifecycleSweep: () => undefined }));
vi.mock("./WorkspaceSelector", () => ({ default: () => null }));
vi.mock("./threads/ThreadSidebarList", () => ({ default: () => null }));
vi.mock("./DeleteConversationDialog", () => ({ default: () => null }));

const cleanupQueue: Array<() => Promise<void>> = [];

const flush = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => await Promise.resolve());
  }
};

async function mount() {
  const { default: WindowSideBar } = await import("./WindowSideBar");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(<WindowSideBar />));
  await flush();
  cleanupQueue.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  return container;
}

afterEach(async () => {
  while (cleanupQueue.length > 0) {
    await cleanupQueue.pop()!();
  }
});

describe("WindowSideBar v1", () => {
  it("shows sessions from all agents by default and filter selectedAgentId does not scope the list", async () => {
    const container = await mount();
    const items = [...container.querySelectorAll("[data-testid='sidebar-session-item']")];
    expect(items.map((item) => item.getAttribute("data-session-id"))).toEqual(["argos-session", "claude-session"]);
    expect(items.map((item) => item.getAttribute("data-agent-id"))).toEqual(["argos", "claude"]);
    expect(container.querySelectorAll("[data-testid='sidebar-session-agent-icon']")).toHaveLength(2);
    expect(container.querySelector("[data-testid='sidebar-agent-filter']")?.textContent).toContain("All agents");
  });

  it("filters the list to one agent from the toolbar without changing selectedAgentId", async () => {
    const container = await mount();
    const trigger = container.querySelector<HTMLButtonElement>("[data-testid='sidebar-agent-filter']");
    expect(trigger).not.toBeNull();
    await act(async () => trigger!.click());
    await flush();
    const option = document.querySelector<HTMLElement>("[data-testid='sidebar-agent-filter-option-claude']");
    expect(option).not.toBeNull();
    await act(async () => option!.click());
    await flush();
    const items = [...container.querySelectorAll("[data-testid='sidebar-session-item']")];
    expect(items.map((item) => item.getAttribute("data-session-id"))).toEqual(["claude-session"]);
    expect(container.querySelector("[data-testid='sidebar-agent-filter']")?.textContent).toContain("Claude Code");
  });

  it("shows a hover details popover with agent, model, last activity and status", async () => {
    const container = await mount();
    const claudeItem = container.querySelector<HTMLElement>("[data-session-id='claude-session']");
    expect(claudeItem).not.toBeNull();
    await act(async () => {
      claudeItem!.focus();
    });
    await flush();
    const popover = document.querySelector("[data-testid='sidebar-session-popover']");
    expect(popover?.textContent).toContain("Claude Code");
    expect(popover?.textContent).toContain("anthropic/claude-sonnet");
    expect(popover?.textContent).toContain("Last active");
    expect(popover?.textContent).toContain("Working");
  });
});
