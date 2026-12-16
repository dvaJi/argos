import { describe, expect, it } from "vitest";
import type { UIAgent } from "#/stores/ui/agent";
import type { UISession } from "#/stores/ui/session";
import {
  collectSidebarFilterAgents,
  formatLastActivity,
  getSessionModelLabel,
  getSessionStatusLabel,
  resolveSessionAgent,
} from "./sidebarV1Logic";

const makeAgent = (id: string, overrides: Partial<UIAgent> = {}): UIAgent => ({
  id,
  name: id,
  type: "acp",
  enabled: true,
  ...overrides,
});

const makeSession = (id: string, agentId: string, overrides: Partial<UISession> = {}): UISession => ({
  id,
  title: `Session ${id}`,
  agentId,
  status: "none",
  projectDir: "/repo",
  isPinned: false,
  isDraft: false,
  sessionKind: "regular",
  parentSessionId: null,
  subagentEnabled: false,
  subagentMeta: null,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

describe("sidebarV1Logic", () => {
  it("includes enabled agents and agents that only appear on historical sessions", () => {
    const agents = [
      makeAgent("argos", { type: "argos" }),
      makeAgent("disabled-unused", { enabled: false }),
      makeAgent("disabled-with-session", { enabled: false }),
    ];
    const sessions = [
      makeSession("draft", "draft-only", { isDraft: true }),
      makeSession("regular", "disabled-with-session"),
      makeSession("unknown", "removed-agent"),
    ];

    expect(collectSidebarFilterAgents(agents, sessions).map((agent) => agent.id)).toEqual([
      "argos",
      "disabled-with-session",
      "removed-agent",
    ]);
  });

  it("falls back to a display-only agent for unknown session agent ids", () => {
    expect(resolveSessionAgent([makeAgent("argos")], "removed-agent")).toMatchObject({
      id: "removed-agent",
      name: "removed-agent",
    });
  });

  it("formats model labels for regular and ACP sessions", () => {
    expect(getSessionModelLabel({ providerId: "openai", modelId: "gpt-5" })).toBe("openai/gpt-5");
    expect(getSessionModelLabel({ providerId: "acp", modelId: "claude-code" })).toBe("claude-code");
    expect(getSessionModelLabel({})).toBeNull();
  });

  it("maps session statuses to readable labels", () => {
    expect(getSessionStatusLabel("working")).toBe("Working");
    expect(getSessionStatusLabel("blocked")).toBe("Pending approval");
    expect(getSessionStatusLabel("new_results")).toBe("New results");
    expect(getSessionStatusLabel("none")).toBe("Idle");
  });

  it("formats last activity relative to now", () => {
    const now = 10_000_000;
    expect(formatLastActivity(now - 10_000, now)).toBe("Just now");
    expect(formatLastActivity(now - 5 * 60_000, now)).toBe("5m ago");
  });
});
