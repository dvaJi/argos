import { describe, expect, test } from "bun:test";
import { clock, describeSchedule, describeTrigger } from "./automations";
import type { Trigger } from "./automations";
import { diffStats, fileName, parentFolder, parseDiff, sortNodes } from "./workspace";

describe("diffs", () => {
  const text = [
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1..2 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,3 +1,3 @@",
    " keep",
    "-old",
    "+new",
    "+more",
    "",
  ].join("\n");

  test("split into kinds without the +/- markers", () => {
    const lines = parseDiff(text);
    expect(lines.map((line) => line.kind)).toEqual([
      "meta",
      "meta",
      "meta",
      "meta",
      "hunk",
      "context",
      "remove",
      "add",
      "add",
    ]);
    expect(lines[6]).toEqual({ kind: "remove", text: "old" });
    expect(diffStats(lines)).toEqual({ added: 2, removed: 1 });
  });

  test("empty text has no lines", () => {
    expect(parseDiff("  \n")).toEqual([]);
  });
});

describe("paths", () => {
  test("folder and name", () => {
    expect(parentFolder("src/lib/a.ts")).toBe("src/lib");
    expect(parentFolder("a.ts")).toBe("");
    expect(fileName("/home/me/project/")).toBe("project");
    expect(fileName(String.raw`C:\code\app.ts`)).toBe("app.ts");
  });

  test("folders first, dot files last", () => {
    const nodes = [
      { name: "b.ts", path: "b", isDirectory: false },
      { name: ".env", path: "e", isDirectory: false },
      { name: "src", path: "s", isDirectory: true },
      { name: ".git", path: "g", isDirectory: true },
      { name: "A.md", path: "a", isDirectory: false },
    ];
    expect(sortNodes(nodes).map((node) => node.name)).toEqual(["src", ".git", "A.md", "b.ts", ".env"]);
  });
});

describe("automations", () => {
  test("schedules in words", () => {
    expect(clock(9, 5)).toBe("09:05");
    expect(describeSchedule({ kind: "daily", hour: 7, minute: 30 })).toBe("Every day at 07:30");
    expect(describeSchedule({ kind: "weekly", dayOfWeek: 1, hour: 18, minute: 0 })).toBe("Every Monday at 18:00");
    expect(describeSchedule({ kind: "cron", expression: "0 * * * *" })).toBe("Cron: 0 * * * *");
  });

  test("triggers in words", () => {
    const base = { id: "t", name: "T", prompt: "p", enabled: true, lastRunAt: null, lastError: null };
    expect(describeTrigger({ ...base, type: "webhook", config: {} } as Trigger)).toBe("A call to its webhook");
    expect(describeTrigger({ ...base, type: "folder", config: { path: "/in", pattern: "*.csv" } } as Trigger)).toBe(
      "Files matching *.csv in /in",
    );
  });
});
