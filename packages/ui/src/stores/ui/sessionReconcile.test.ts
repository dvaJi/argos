// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionListItem } from "@argos/shared/types/agent-interface";

const daemon = vi.hoisted(() => ({
  listLightweight: vi.fn(),
  selectedAgentId: null as string | null,
  setSelectedAgent: vi.fn((id: string | null) => {
    daemon.selectedAgentId = id;
  }),
}));

vi.mock("../../../api/SessionClient", () => ({
  createSessionClient: () => ({
    listLightweight: daemon.listLightweight,
    onUpdated: () => () => {},
    onStatusChanged: () => () => {},
  }),
}));
vi.mock("../../../api/ChatClient", () => ({ createChatClient: () => ({}) }));
vi.mock("../../../api/ConfigClient", () => ({
  createConfigClient: () => ({
    getSetting: async () => "project",
    setSetting: async () => undefined,
    onEntriesChanged: () => () => {},
  }),
}));
vi.mock("../../../api/OnboardingClient", () => ({
  createOnboardingClient: () => ({
    completeStep: async () => undefined,
    getState: async () => null,
  }),
}));
vi.mock("#api/TabClient", () => ({
  createTabClient: () => ({
    notifyRendererReady: async () => undefined,
    notifyRendererActivated: async () => undefined,
  }),
}));
vi.mock("#api/runtime", () => ({ getRuntimeWebContentsId: () => 1 }));
vi.mock("#/lib/download", () => ({ downloadBlob: () => undefined }));
vi.mock("#/lib/onboardingResume", () => ({
  readGuidedOnboardingResumeIntent: () => null,
  requestGuidedOnboardingResume: () => undefined,
}));
vi.mock("./agent", () => ({
  agentStore: {
    get state() {
      return { selectedAgentId: daemon.selectedAgentId };
    },
  },
  setSelectedAgent: daemon.setSelectedAgent,
}));
vi.mock("./pageRouter", () => ({
  goToChat: () => undefined,
  goToNewThread: () => undefined,
}));
vi.mock("./message", () => ({
  setCurrentSessionId: () => undefined,
  clearStreamingState: () => undefined,
  loadMessages: async () => undefined,
}));

function makeListItem(id: string, updatedAt: number): SessionListItem {
  return {
    id,
    title: `Session ${id}`,
    agentId: "agent-1",
    status: "idle",
    projectDir: "/tmp/project",
    isPinned: false,
    isDraft: false,
    sessionKind: "regular",
    parentSessionId: null,
    subagentEnabled: false,
    subagentMeta: null,
    providerId: "provider-1",
    modelId: "model-1",
    createdAt: updatedAt,
    updatedAt,
    archivedAt: null,
  } as SessionListItem;
}

async function importSessionStore() {
  // oxlint-disable-next-line landmines/no-cold-import-in-test -- fresh module state per test
  return await import("./session");
}

describe("session list reconciliation", () => {
  beforeEach(() => {
    vi.resetModules();
    daemon.listLightweight.mockReset();
    daemon.selectedAgentId = null;
    daemon.setSelectedAgent.mockClear();
  });

  it("merges newly created external sessions into the list without resetting pagination", async () => {
    const { sessionStore, reconcileSessions } = await importSessionStore();
    sessionStore.setState((prev) => ({
      ...prev,
      sessions: [{ id: "older-page", title: "Older", updatedAt: 1 } as never],
      hasLoadedInitialPage: true,
      hasMore: true,
      nextCursor: { updatedAt: 2, id: "older-page" },
      loading: false,
    }));
    daemon.listLightweight.mockResolvedValue({
      items: [makeListItem("external-trigger", 300)],
      hasMore: true,
      nextCursor: { updatedAt: 300, id: "external-trigger" },
    });

    await reconcileSessions();

    expect(daemon.listLightweight).toHaveBeenCalledTimes(1);
    expect(sessionStore.state.sessions.map((session) => session.id)).toEqual(["older-page", "external-trigger"]);
    expect(sessionStore.state.loading).toBe(false);
    expect(sessionStore.state.hasMore).toBe(true);
    expect(sessionStore.state.nextCursor).toEqual({ updatedAt: 2, id: "older-page" });
  });

  it("does not overwrite the user's selected agent during background reconciliation", async () => {
    daemon.selectedAgentId = "agent-b";
    const { sessionStore, reconcileSessions } = await importSessionStore();
    sessionStore.setState((prev) => ({
      ...prev,
      sessions: [{ id: "active-a", title: "Session A", agentId: "agent-a", updatedAt: 1 } as never],
      activeSessionId: "active-a",
      hasLoadedInitialPage: true,
    }));
    daemon.listLightweight.mockResolvedValue({
      items: [makeListItem("active-a", 1)],
      hasMore: false,
      nextCursor: null,
    });

    await reconcileSessions();

    expect(daemon.selectedAgentId).toBe("agent-b");
    expect(daemon.setSelectedAgent).not.toHaveBeenCalled();
  });

  it("hydrates the first page if the initial fetch never completed", async () => {
    const { sessionStore, reconcileSessions } = await importSessionStore();
    daemon.listLightweight.mockResolvedValue({
      items: [makeListItem("external-scheduled", 400)],
      hasMore: false,
      nextCursor: null,
    });

    await reconcileSessions();

    expect(sessionStore.state.hasLoadedInitialPage).toBe(true);
    expect(sessionStore.state.hasMore).toBe(false);
    expect(sessionStore.state.nextCursor).toBeNull();
    expect(sessionStore.state.sessions.map((session) => session.id)).toEqual(["external-scheduled"]);
  });

  it("deduplicates concurrent reconciliations", async () => {
    const { reconcileSessions } = await importSessionStore();
    let resolveRequest!: (value: unknown) => void;
    daemon.listLightweight.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve;
        }),
    );

    const first = reconcileSessions();
    const second = reconcileSessions();
    await Promise.resolve();
    await Promise.resolve();
    expect(daemon.listLightweight).toHaveBeenCalledTimes(1);
    resolveRequest({ items: [], hasMore: false, nextCursor: null });
    await Promise.all([first, second]);
    expect(daemon.listLightweight).toHaveBeenCalledTimes(1);
  });

  it("keeps the existing list when reconciliation fails", async () => {
    const { sessionStore, reconcileSessions } = await importSessionStore();
    sessionStore.setState((prev) => ({
      ...prev,
      sessions: [{ id: "existing", title: "Existing", updatedAt: 1 } as never],
      hasLoadedInitialPage: true,
    }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    daemon.listLightweight.mockRejectedValue(new Error("offline"));

    await reconcileSessions();

    expect(sessionStore.state.sessions.map((session) => session.id)).toEqual(["existing"]);
    warn.mockRestore();
  });
});
