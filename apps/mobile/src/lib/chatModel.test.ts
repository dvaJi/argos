import { describe, expect, test } from "bun:test";
import {
  applySnapshot,
  attachmentNote,
  blocksToParts,
  isRunningStatus,
  mergeHistory,
  parseStoredMessage,
  pendingInteractions,
  partKeys,
  prependPage,
  runningTool,
  summarizeParams,
  toolCategory,
  toolSummary,
} from "./chatModel";
import type { ToolCall } from "./chatModel";
import type { ChatMessage } from "./chatModel";

// Shapes captured from a real daemon (argos agent, manualApproval: true).
const permissionBlock = (status: string) => ({
  type: "action",
  action_type: "tool_call_permission",
  status,
  tool_call: { id: "call_00", name: "write", params: String.raw`{"path":"probe-perm.txt","content":"hi\n"}` },
  extra: { needsUserAction: true, permissionRequestId: "req-1", providerId: "deepseek" },
});

describe("assistant blocks", () => {
  test("a prompt the daemon recovered after a restart shows as expired, not answered", () => {
    const [part] = blocksToParts([permissionBlock("error")], true);
    expect(part).toMatchObject({ kind: "interaction", interaction: { state: "expired" } });
  });

  test("text, tools and prompts keep server order; text blocks merge", () => {
    const parts = blocksToParts(
      [
        { type: "content", content: "Let me " },
        { type: "content", content: "check." },
        { type: "tool_call", tool_call: { name: "read", params: '{"path":"src/a.ts"}' } },
        { type: "tool_call", status: "error", tool_call: { name: "bash", params: '{"command":"pnpm test"}' } },
        permissionBlock("pending"),
        { type: "content", content: "Done." },
      ],
      true,
    );
    expect(parts.map((part) => part.kind)).toEqual(["markdown", "tools", "interaction", "markdown"]);
    expect(parts[0]).toEqual({ kind: "markdown", text: "Let me check." });
    expect(parts[1]).toEqual({
      kind: "tools",
      tools: [
        { id: "", name: "read", category: "read", detail: "src/a.ts", failed: false, running: false },
        { id: "", name: "bash", category: "command", detail: "pnpm test", failed: true, running: false },
      ],
    });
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

  test("denied calls count as failed; loading calls as running", () => {
    const [part] = blocksToParts(
      [
        { type: "tool_call", status: "denied", tool_call: { name: "bash", params: '{"command":"rm -rf build"}' } },
        { type: "tool_call", status: "loading", tool_call: { name: "bash", params: '{"command":"bun test"}' } },
      ],
      true,
    );
    expect(part.kind === "tools" && part.tools.map(({ failed, running }) => ({ failed, running }))).toEqual([
      { failed: true, running: false },
      { failed: false, running: true },
    ]);
    expect(part.kind === "tools" && runningTool(part.tools)?.detail).toBe("bun test");
  });

  test("part keys stay put when the thinking line goes away", () => {
    const text = { type: "content", content: "Looking." };
    const read = { type: "tool_call", tool_call: { id: "call_1", name: "read", params: '{"path":"a.ts"}' } };
    const thinking = { type: "reasoning_content", status: "loading", content: "hmm" };
    const before = partKeys(blocksToParts([text, read, { type: "content", content: "So" }, thinking], true));
    const after = partKeys(blocksToParts([text, read, { type: "content", content: "So far" }], true));
    expect(before).toEqual(["markdown#0", "tools:call_1", "markdown#1", "activity#0"]);
    expect(after).toEqual(before.slice(0, 3));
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

describe("snapshots and history", () => {
  const user = (id: string): ChatMessage => ({ id, role: "user", text: id, parts: [], state: "done" });
  const ids = (list: Array<ChatMessage>) => list.map((message) => message.id);

  test("a prompt-only snapshot keeps the reply so far", () => {
    const current = blocksToParts([{ type: "content", content: "Working on it." }, permissionBlock("granted")], true);
    const prompt = blocksToParts(
      [
        {
          type: "action",
          action_type: "elicitation_request",
          status: "pending",
          extra: {
            elicitationRequestId: "el-1",
            elicitationPayload: JSON.stringify({ mode: "url", url: "https://x" }),
          },
        },
      ],
      true,
    );
    const merged = applySnapshot(current, prompt);
    expect(merged.map((part) => part.kind)).toEqual(["markdown", "interaction", "interaction"]);
    expect(merged[2]).toMatchObject({ interaction: { kind: "elicitation", toolCallId: "el-1" } });
    // The same prompt again updates in place.
    expect(applySnapshot(merged, prompt)).toHaveLength(3);
    // A full snapshot still replaces everything.
    const full = blocksToParts([{ type: "content", content: "Done." }], true);
    expect(applySnapshot(merged, full)).toEqual(full);
  });

  test("questions take typed answers unless the agent turns them off", () => {
    const question = (extra: Record<string, unknown>) =>
      blocksToParts(
        [{ type: "action", action_type: "question_request", status: "pending", tool_call: { id: "q" }, extra }],
        true,
      )[0];
    expect(question({})).toMatchObject({ interaction: { allowCustom: true } });
    expect(question({ questionCustom: false })).toMatchObject({ interaction: { allowCustom: false } });
  });

  test("a sliding window keeps loaded older pages", () => {
    const current = [user("1"), user("2"), user("3"), user("4"), user("local-9")];
    const result = mergeHistory(current, [user("3"), user("4"), user("5")]);
    expect(result.kept).toBe(true);
    expect(ids(result.messages)).toEqual(["1", "2", "3", "4", "5"]);
  });

  test("messages deleted inside the window disappear", () => {
    const result = mergeHistory([user("1"), user("2"), user("3")], [user("2")]);
    expect(ids(result.messages)).toEqual(["1", "2"]);
  });

  test("a window with nothing in common resets", () => {
    const result = mergeHistory([user("1"), user("2")], [user("7"), user("8")]);
    expect(result).toEqual({ messages: [user("7"), user("8")], kept: false });
    expect(mergeHistory([], [user("1")]).kept).toBe(false);
  });

  test("older pages prepend without duplicates", () => {
    expect(ids(prependPage([user("3"), user("4")], [user("1"), user("2"), user("3")]))).toEqual(["1", "2", "3", "4"]);
  });
});

describe("tool rows", () => {
  const tool = (name: string, detail = ""): ToolCall => ({
    id: "",
    name,
    category: toolCategory(name),
    detail,
    failed: false,
    running: false,
  });

  test("categories cover Argos tool names and ACP titles", () => {
    expect(["read", "bash", "edit", "write", "grep", "web_fetch", "todo"].map(toolCategory)).toEqual([
      "read",
      "command",
      "edit",
      "edit",
      "search",
      "web",
      "other",
    ]);
    expect(toolCategory("Read file.ts")).toBe("read");
    expect(toolCategory("Run pnpm test")).toBe("command");
    // Short names only count as whole words.
    expect(["list_tools", "duplicate", "prefetch", "rerun", "tools"].map(toolCategory)).toEqual([
      "read",
      "other",
      "other",
      "other",
      "other",
    ]);
  });

  test("summaries read like activity lines", () => {
    expect(toolSummary([tool("read", "a.ts")])).toBe("Read 1 file");
    expect(toolSummary([tool("bash", "pnpm db:migrate")])).toBe("pnpm db:migrate");
    expect(toolSummary([tool("bash")])).toBe("Ran 1 command");
    expect(toolSummary([tool("read"), tool("read"), tool("edit"), tool("bash", "x")])).toBe(
      "Read 2 files, edited 1 file, ran 1 command",
    );
    expect(toolSummary([tool("todo")])).toBe("Used todo");
    expect(toolSummary([tool("todo"), tool("memory")])).toBe("Used 2 tools");
  });
});

describe("photo attachments", () => {
  test("stored user messages note attached photos", () => {
    const message = parseStoredMessage({
      id: "u1",
      role: "user",
      content: JSON.stringify({ text: "What's this?", files: [{ name: "a.jpg", path: "", mimeType: "image/jpeg" }] }),
    });
    expect(message.text).toBe("What's this?\n[1 photo]");
    expect(attachmentNote("", 2)).toBe("[2 photos]");
    expect(attachmentNote("hi", 0)).toBe("hi");
  });
});

describe("artifacts", () => {
  test("content blocks split into text and artifact parts", () => {
    const parts = blocksToParts(
      [
        {
          type: "content",
          content: 'Before <antArtifact identifier="a" type="text/html" title="Page"><h1>Hi</h1></antArtifact> after',
        },
      ],
      false,
    );

    expect(parts.map((part) => part.kind)).toEqual(["markdown", "artifact", "markdown"]);
    expect(parts[1]).toMatchObject({
      artifact: { identifier: "a", title: "Page", type: "text/html", content: "<h1>Hi</h1>", loading: false },
    });
  });

  test("a streaming artifact stays loading; artifact-thinking shows a line", () => {
    const parts = blocksToParts(
      [
        { type: "artifact-thinking", status: "loading" },
        { type: "content", content: '<antArtifact identifier="a" type="text/markdown" title="Doc"># half' },
      ],
      true,
    );

    expect(parts[0]).toEqual({ kind: "activity", text: "Generating artifact…" });
    expect(parts[1]).toMatchObject({ kind: "artifact", artifact: { loading: true, content: "# half" } });
  });

  test("restored messages keep artifacts and stable keys", () => {
    const stored = parseStoredMessage({
      id: "m1",
      role: "assistant",
      status: "sent",
      content: JSON.stringify([
        {
          type: "content",
          content: '<antArtifact identifier="x" type="text/html" title="X">x</antArtifact>',
        },
      ]),
    });

    expect(stored.parts[0]).toMatchObject({ kind: "artifact", artifact: { identifier: "x" } });
    expect(partKeys(stored.parts)).toEqual(["artifact:x"]);
  });
});

describe("isRunningStatus", () => {
  test("treats generating and blocked sessions as running", () => {
    expect(isRunningStatus("generating")).toBe(true);
    expect(isRunningStatus("blocked")).toBe(true);
  });

  test("treats settled or unknown statuses as idle", () => {
    for (const status of ["idle", "done", "error", undefined, null, "working"]) {
      expect(isRunningStatus(status)).toBe(false);
    }
  });
});
