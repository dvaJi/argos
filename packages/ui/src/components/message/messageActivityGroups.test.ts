import { describe, expect, it } from "vitest";
import type { DisplayAssistantMessageBlock } from "#/components/chat/messageListItems";
import { buildAssistantRenderItems } from "./messageActivityGroups";
import type { AssistantRenderItem } from "./messageActivityGroups";

function block(value: Record<string, unknown>): DisplayAssistantMessageBlock {
  return {
    type: "content",
    status: "success",
    timestamp: 1,
    ...value,
  } as DisplayAssistantMessageBlock;
}

const tool = (id: string, name: string, timestamp: number, status = "success") =>
  block({ id, type: "tool_call", status, timestamp, tool_call: { id, name, params: "{}" } });
const text = (id: string, content: string, timestamp: number) => block({ id, type: "content", content, timestamp });
const thought = (id: string, content: string, timestamp: number, status = "success") =>
  block({ id, type: "reasoning_content", content, timestamp, status });

function build(blocks: Array<DisplayAssistantMessageBlock>, isSettled = true): Array<AssistantRenderItem> {
  return buildAssistantRenderItems({ blocks, messageId: "message-1", messageUpdatedAt: 10, isSettled });
}

const shape = (items: Array<AssistantRenderItem>) =>
  items.map((item) => (item.kind === "activity-run" ? `run(${item.blocks.length})` : item.block.type));

describe("buildAssistantRenderItems keys", () => {
  it("keeps a tool call and its permission action unique when they share a toolCallId", () => {
    const items = buildAssistantRenderItems({
      blocks: [
        tool("call_1", "bash", 2),
        block({
          id: "call_1",
          type: "action",
          action_type: "tool_call_permission",
          status: "pending",
          timestamp: 3,
          content: "Pi requests permission to run bash.",
        }),
      ],
      messageId: "message-1",
      messageUpdatedAt: 10,
      isSettled: false,
      showContinueMarkers: true,
    });
    const keys = items.map((item) => item.key);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("deduplicates repeated tool-call status snapshots", () => {
    const items = build([tool("call_1", "bash", 2, "loading"), tool("call_1", "bash", 3)], false);
    expect(items).toHaveLength(1);
    expect(items[0]?.kind === "activity-run" && items[0].blocks[0]?.status).toBe("success");
  });
});

describe("buildAssistantRenderItems activity runs", () => {
  it("merges consecutive tool calls and reasoning into one run between narrative text", () => {
    const items = build([
      text("t1", "I'll take a look at the project.", 1),
      thought("r1", "Checking the parser", 2),
      tool("c1", "bash", 3),
      tool("c2", "read_file", 4),
      text("t2", "Fixing it:", 5),
      tool("c3", "edit_file", 6),
      text("t3", "Both tests pass now.", 7),
    ]);
    expect(shape(items)).toEqual(["content", "run(3)", "content", "run(1)", "content"]);
  });

  it("renders a live stream with the same structure as settled history", () => {
    const blocks = [
      text("t1", "Looking.", 1),
      tool("c1", "bash", 2),
      tool("c2", "read_file", 3),
      text("t2", "Done.", 4),
    ];
    expect(shape(build(blocks, false))).toEqual(shape(build(blocks, true)));
    expect(build(blocks, false).map((item) => item.key)).toEqual(build(blocks, true).map((item) => item.key));
  });

  it("keeps a run's key while the run grows during streaming", () => {
    const first = build([text("t1", "Looking.", 1), tool("c1", "read_file", 2, "loading")], false);
    const later = build(
      [
        text("t1", "Looking.", 1),
        tool("c1", "read_file", 2),
        tool("c2", "read_file", 3),
        tool("c3", "bash", 4, "loading"),
      ],
      false,
    );
    expect(first[1]?.key).toBe(later[1]?.key);
  });

  it("does not let empty text or invisible actions split a run", () => {
    const items = build([
      tool("c1", "bash", 1),
      text("empty", "   ", 2),
      block({ id: "a1", type: "action", action_type: "tool_call_permission", timestamp: 3 }),
      tool("c2", "bash", 4),
    ]);
    expect(shape(items)).toEqual(["run(2)"]);
  });

  it("keeps a live, still-empty reasoning block (Thinking) but drops empty settled reasoning", () => {
    expect(shape(build([thought("r1", "", 1, "loading")], false))).toEqual(["run(1)"]);
    expect(shape(build([thought("r1", "", 1)], true))).toEqual([]);
  });

  it("lets visible boundaries like questions split runs", () => {
    const items = build([
      tool("c1", "bash", 1),
      block({ id: "q1", type: "action", action_type: "question_request", timestamp: 2 }),
      tool("c2", "bash", 3),
    ]);
    expect(shape(items)).toEqual(["run(1)", "action", "run(1)"]);
  });
});
