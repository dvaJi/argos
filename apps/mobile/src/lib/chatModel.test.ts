import { describe, expect, test } from "bun:test";
import { blocksToParts, parseStoredMessage, pendingInteractions, summarizeParams } from "./chatModel";

// Shapes captured from a real daemon (argos agent, manualApproval: true).
const permissionBlock = (status: string) => ({
  type: "action",
  action_type: "tool_call_permission",
  status,
  tool_call: { id: "call_00", name: "write", params: String.raw`{"path":"probe-perm.txt","content":"hi\n"}` },
  extra: { needsUserAction: true, permissionRequestId: "req-1", providerId: "deepseek" },
});

describe("assistant blocks", () => {
  test("text, tools and prompts keep server order; text blocks merge", () => {
    const parts = blocksToParts(
      [
        { type: "content", content: "Let me " },
        { type: "content", content: "check." },
        { type: "tool_call", tool_call: { name: "read" } },
        { type: "tool_call", tool_call: { name: "bash" } },
        permissionBlock("pending"),
        { type: "content", content: "Done." },
      ],
      true,
    );
    expect(parts.map((part) => part.kind)).toEqual(["markdown", "activity", "interaction", "markdown"]);
    expect(parts[0]).toEqual({ kind: "markdown", text: "Let me check." });
    expect(parts[1]).toEqual({ kind: "activity", text: "Used bash" });
    expect(parts[2]).toMatchObject({
      interaction: {
        kind: "permission",
        toolCallId: "call_00",
        toolName: "write",
        detail: "probe-perm.txt",
        state: "pending",
      },
    });
  });

  test("thinking shows only while streaming", () => {
    const thinking = [{ type: "reasoning_content", status: "loading", content: "hmm" }];
    expect(blocksToParts(thinking, true)).toEqual([{ kind: "activity", text: "Thinking…" }]);
    expect(blocksToParts(thinking, false)).toEqual([]);
  });

  test("question prompts carry their text and options", () => {
    const [part] = blocksToParts(
      [
        {
          type: "action",
          action_type: "question_request",
          status: "pending",
          tool_call: { id: "q1", name: "question" },
          extra: {
            questionHeader: "Pick one",
            questionText: "Which DB?",
            questionOptions: '[{"label":"SQLite"},{"label":"Postgres"}]',
          },
        },
      ],
      true,
    );
    expect(part).toMatchObject({
      interaction: { kind: "question", question: "Pick one\nWhich DB?", options: ["SQLite", "Postgres"] },
    });
  });
});

describe("restored messages", () => {
  test("a pending prompt survives a restore; answered ones are not pending", () => {
    const pending = parseStoredMessage({
      id: "m1",
      role: "assistant",
      status: "pending",
      content: JSON.stringify([permissionBlock("pending")]),
    });
    const granted = parseStoredMessage({
      id: "m2",
      role: "assistant",
      status: "sent",
      content: JSON.stringify([permissionBlock("granted")]),
    });
    expect(pending.state).toBe("streaming");
    expect(pendingInteractions([pending, granted])).toEqual([
      { messageId: "m1", interaction: expect.objectContaining({ toolCallId: "call_00", state: "pending" }) },
    ]);
  });

  test("a prompt left pending by a run that ended is shown as expired", () => {
    const stale = parseStoredMessage(
      { id: "m1", role: "assistant", status: "pending", content: JSON.stringify([permissionBlock("pending")]) },
      false,
    );
    expect(stale.state).toBe("done");
    expect(pendingInteractions([stale])).toEqual([]);
    expect(stale.parts[0]).toMatchObject({ interaction: { state: "expired" } });
  });

  test("user messages unwrap their JSON payload", () => {
    expect(
      parseStoredMessage({ id: "u", role: "user", status: "sent", content: '{"text":"hi","files":[]}' }).text,
    ).toBe("hi");
  });
});

test("param summaries prefer the most telling field", () => {
  expect(summarizeParams('{"command":"ls -la","cwd":"/"}')).toBe("ls -la");
  expect(summarizeParams("not json")).toBe("not json");
  expect(summarizeParams(undefined)).toBe("");
});
