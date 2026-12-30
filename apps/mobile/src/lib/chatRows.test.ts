import { describe, expect, test } from "bun:test";
import { buildChatRow, buildChatRows, matchesFilter, sameChatRow, sectionChatRows } from "./chatRows";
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
    expect(row.time).toBe("now");
    expect(row.details).toBe("Claude · App");
  });

  test("falls back to the folder name and agent id when labels are missing", () => {
    const row = buildChatRows([chat({ title: "   ", projectDir: "/other/tool" })], new Map(), [], NOW)[0]!;
    expect(row.title).toBe("Untitled chat");
    expect(row.agentName).toBe("agent-1");
    expect(row.details).toBe("agent-1 · tool");
  });

  test("resolves a worktree chat to its repository project", () => {
    const row = buildChatRows(
      [chat({ projectDir: "/data/worktrees/app-1" })],
      new Map([["agent-1", "Claude"]]),
      [project],
      NOW,
    )[0]!;
    expect(row.details).toBe("Claude · App");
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

describe("chat list sections", () => {
  const noon = new Date(2026, 11, 29, 12).getTime();
  const at = (id: string, updatedAt: number, pinned = false) =>
    buildChatRow(chat({ id, updatedAt, pinned }), "Claude", "", noon);

  test("groups by calendar day, with pinned chats first whatever their age", () => {
    const sections = sectionChatRows(
      [
        at("pinned", new Date(2026, 5, 1).getTime(), true),
        at("morning", new Date(2026, 11, 29, 0, 5).getTime()),
        at("last-night", new Date(2026, 11, 28, 23, 55).getTime()),
        at("week", new Date(2026, 11, 22, 8).getTime()),
        at("old", new Date(2026, 11, 21, 23).getTime()),
      ],
      noon,
    );
    expect(sections.map((section) => [section.title, section.rows.map((row) => row.chat.id)])).toEqual([
      ["Pinned", ["pinned"]],
      ["Today", ["morning"]],
      ["Yesterday", ["last-night"]],
      ["Previous 7 days", ["week"]],
      ["Older", ["old"]],
    ]);
  });

  test("leaves out empty sections, and a clock ahead of the phone's still counts as today", () => {
    expect(sectionChatRows([], noon)).toEqual([]);
    expect(sectionChatRows([at("ahead", noon + 86_400_000)], noon).map((section) => section.title)).toEqual(["Today"]);
  });

  test("filters by what needs the user and what is running", () => {
    const row = (status: Conversation["status"]) => buildChatRow(chat({ status }), "Claude", "", NOW);
    expect(matchesFilter(row("blocked"), "attention")).toBe(true);
    expect(matchesFilter(row("error"), "attention")).toBe(true);
    expect(matchesFilter(row("generating"), "attention")).toBe(false);
    expect(matchesFilter(row("generating"), "working")).toBe(true);
    expect(matchesFilter(row("idle"), "working")).toBe(false);
    expect(matchesFilter(row("idle"), "all")).toBe(true);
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
