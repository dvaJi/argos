import { describe, expect, test } from "bun:test";
import { buildChatRow, buildChatRows, sameChatRow } from "./chatRows";
import type { Conversation } from "./conversations";
import type { Project } from "./projects";
import { relativeTime } from "./time";

const NOW = 1_800_000_000_000;

function chat(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: "c1",
    title: "Fix the list",
    agentId: "agent-1",
    projectDir: "/code/app",
    status: "idle",
    updatedAt: NOW - 10_000,
    pinned: false,
    ...overrides,
  };
}

const project: Project = {
  path: "/code/app",
  key: "/code/app",
  name: "App",
  customName: "App",
  pinned: false,
  archived: false,
  chatCount: 1,
  lastUsedAt: NOW,
  defaultModel: null,
  startsInWorktree: false,
  worktrees: ["/data/worktrees/app-1"],
};

describe("chat rows", () => {
  test("precomputes title, badge and details outside the row renderer", () => {
    const row = buildChatRows(
      [chat({ title: "  Fix the list  ", status: "blocked", pinned: true })],
      new Map([["agent-1", "Claude"]]),
      [project],
      NOW,
    )[0]!;
    expect(row.title).toBe("Fix the list");
    expect(row.badge).toBe("attention");
    expect(row.pinned).toBe(true);
    expect(row.details).toBe("Claude · App · now");
  });

  test("falls back to the folder name and agent id when labels are missing", () => {
    const row = buildChatRows([chat({ title: "   ", projectDir: "/other/tool" })], new Map(), [], NOW)[0]!;
    expect(row.title).toBe("Untitled chat");
    expect(row.agentName).toBe("agent-1");
    expect(row.details).toBe("agent-1 · tool · now");
  });

  test("resolves a worktree chat to its repository project", () => {
    const row = buildChatRows(
      [chat({ projectDir: "/data/worktrees/app-1" })],
      new Map([["agent-1", "Claude"]]),
      [project],
      NOW,
    )[0]!;
    expect(row.details).toBe("Claude · App · now");
  });

  test("a fresh object with unchanged content compares equal", () => {
    const before = buildChatRow(chat(), "Claude", "App", NOW);
    const after = buildChatRow(chat(), "Claude", "App", NOW + 1000);
    expect(sameChatRow(before, after)).toBe(true);
  });

  test("status, title, project label and time changes compare unequal", () => {
    const base = buildChatRow(chat(), "Claude", "App", NOW);
    expect(sameChatRow(base, buildChatRow(chat({ status: "generating" }), "Claude", "App", NOW))).toBe(false);
    expect(sameChatRow(base, buildChatRow(chat({ title: "Renamed" }), "Claude", "App", NOW))).toBe(false);
    expect(sameChatRow(base, buildChatRow(chat(), "Claude", "Other", NOW))).toBe(false);
    expect(sameChatRow(base, buildChatRow(chat(), "Claude", "App", NOW + 120_000))).toBe(false);
  });
});

describe("relativeTime", () => {
  test("formats minutes, hours and days compactly", () => {
    expect(relativeTime(NOW - 10_000, NOW)).toBe("now");
    expect(relativeTime(NOW - 5 * 60_000, NOW)).toBe("5m");
    expect(relativeTime(NOW - 3 * 3_600_000, NOW)).toBe("3h");
    expect(relativeTime(NOW - 2 * 86_400_000, NOW)).toBe("2d");
  });

  test("older timestamps use the locale date and reuse it", () => {
    const timestamp = NOW - 30 * 86_400_000;
    const expected = new Date(timestamp).toLocaleDateString();
    expect(relativeTime(timestamp, NOW)).toBe(expected);
    expect(relativeTime(timestamp + 60_000, NOW)).toBe(expected);
  });
});
