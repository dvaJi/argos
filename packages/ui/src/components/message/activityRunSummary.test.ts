import { describe, expect, it } from "vitest";
import type { DisplayAssistantMessageBlock } from "#/components/chat/messageListItems";
import { summarizeActivityRun } from "./activityRunSummary";
import type { SummarySegment } from "./activityRunSummary";

const tool = (id: string, name: string, params: Record<string, unknown> = {}, status = "success") =>
  ({
    id,
    type: "tool_call",
    status,
    timestamp: 1,
    tool_call: { id, name, params: JSON.stringify(params) },
  }) as DisplayAssistantMessageBlock;

const thought = (status: string, start?: number, end?: number) =>
  ({
    type: "reasoning_content",
    status,
    timestamp: 1,
    content: "…",
    reasoning_time: start !== undefined && end !== undefined ? { start, end } : undefined,
  }) as DisplayAssistantMessageBlock;

const phrase = (segment: SummarySegment): string =>
  [
    segment.verb,
    segment.count ? `${segment.count.value} ${segment.count.value === 1 ? segment.count.one : segment.count.many}` : "",
    segment.object ?? "",
  ]
    .filter(Boolean)
    .join(" ");

const line = (blocks: Array<DisplayAssistantMessageBlock>) => summarizeActivityRun(blocks).segments.map(phrase);

describe("summarizeActivityRun", () => {
  it("reads like the reference: kinds in order of first appearance", () => {
    expect(
      line([
        tool("1", "bash", { command: "bun test" }),
        ...["a", "b", "c", "d", "e", "f"].map((name) => tool(name, "read_file", { path: `src/${name}.ts` })),
      ]),
    ).toEqual(["Ran 1 command", "Read 6 files"]);
  });

  it("names the file when one file was edited, counts when several were", () => {
    expect(line([tool("1", "edit_file", { path: "/home/u/demo/src/duration.ts" })])).toEqual(["Edited duration.ts"]);
    expect(
      line([tool("1", "edit_file", { path: "src/a/index.ts" }), tool("2", "edit_file", { path: "src/b/index.ts" })]),
    ).toEqual(["Edited 2 files"]);
    expect(line([tool("1", "edit_file", { path: "src/a.ts" }), tool("2", "edit_file", { path: "src/a.ts" })])).toEqual([
      "Edited a.ts",
    ]);
  });

  it("counts distinct files read, not calls", () => {
    expect(line([tool("1", "read_file", { path: "a.ts" }), tool("2", "read_file", { path: "a.ts" })])).toEqual([
      "Read 1 file",
    ]);
  });

  it("treats find-and-replace style tools as edits, not searches", () => {
    expect(line([tool("1", "search_replace", { path: "a.ts" })])).toEqual(["Edited a.ts"]);
    expect(line([tool("1", "grep", { pattern: "foo" })])).toEqual(["Searched 1 pattern"]);
  });

  it("shows Thinking while reasoning streams, then the summed duration", () => {
    expect(line([thought("loading")])).toEqual(["Thinking"]);
    expect(line([thought("success", 0, 2500), thought("success", 3000, 5000)])).toEqual(["Thought for 4s"]);
    expect(line([thought("success")])).toEqual(["Thought"]);
  });

  it("marks running and failed kinds, and exposes what is in flight", () => {
    const summary = summarizeActivityRun([
      tool("1", "read_file", { path: "a.ts" }),
      tool("2", "bash", { command: "bun   test\n --watch" }, "loading"),
    ]);
    expect(summary.segments.map((segment) => [segment.key, segment.running])).toEqual([
      ["read", false],
      ["command", true],
    ]);
    expect(summary.activeDetail).toBe("bun test --watch");
    expect(summarizeActivityRun([tool("1", "bash", {}, "error")]).segments[0]?.failed).toBe(true);
    expect(summarizeActivityRun([tool("1", "bash", { command: "ls" })]).activeDetail).toBeNull();
  });

  it("keeps the earlier running detail when a later call finishes first", () => {
    const summary = summarizeActivityRun([
      tool("1", "bash", { command: "bun test" }, "loading"),
      tool("2", "read_file", { path: "a.ts" }),
    ]);
    expect(summary.activeDetail).toBe("bun test");
  });

  it("names a single generic tool and counts several", () => {
    expect(line([tool("1", "browser_navigate")])).toEqual(["Called browser navigate"]);
    expect(line([tool("1", "browser_navigate"), tool("2", "browser_click")])).toEqual(["Used 2 tools"]);
  });
});
