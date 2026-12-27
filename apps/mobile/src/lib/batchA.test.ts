import { describe, expect, test } from "bun:test";
import { fromAgentMode, planCardState, toAgentMode } from "./agentMode";
import type { SessionPlan } from "./agentMode";
import { acpOptionKind, acpOptionValue, sortAcpOptions } from "./models";
import { createRequestVersion, queuedMessages } from "./pendingInputs";
import type { PendingInput } from "./pendingInputs";
import { cleanSnippet, groupHits } from "./search";
import { describeUndo } from "./sessionActions";

describe("agent modes", () => {
  test("map from the stored flags in the desktop's precedence", () => {
    expect(toAgentMode({ planMode: true, permissionMode: "full_access" })).toBe("plan");
    expect(toAgentMode({ permissionMode: "full_access", manualApproval: true })).toBe("bypass");
    expect(toAgentMode({ manualApproval: true })).toBe("manual");
    expect(toAgentMode({})).toBe("auto");
  });

  test("round-trip through the flags", () => {
    for (const mode of ["plan", "manual", "auto", "bypass"] as const) {
      expect(toAgentMode(fromAgentMode(mode))).toBe(mode);
    }
  });

  test("plan card shows only in Plan mode", () => {
    const plan = { revision: 1, steps: ["a"] } as SessionPlan;
    expect(planCardState(plan, "plan", false)).toBe("pending");
    expect(planCardState(plan, "plan", true)).toBe("revising");
    expect(planCardState(plan, "auto", false)).toBeNull();
    expect(planCardState(null, "plan", false)).toBeNull();
  });
});

describe("ACP options", () => {
  const options = [
    { id: "model", label: "Model", type: "select" as const, currentValue: "a", options: [{ value: "a", label: "A" }] },
    {
      id: "mode",
      label: "Session mode",
      type: "select" as const,
      currentValue: "default",
      options: [{ value: "default", label: "Default" }],
    },
  ];

  test("tell the mode option from the model option", () => {
    expect(options.map(acpOptionKind)).toEqual(["model", "mode"]);
  });

  test("kinds come from the category, else from the id or label", () => {
    const kind = (id: string, category: string | null = null) => acpOptionKind({ id, label: id, category });
    expect(kind("x", "thought_level")).toBe("reasoning");
    expect(kind("reasoning_effort")).toBe("reasoning");
    expect(kind("collaboration_mode")).toBe("collaboration");
    expect(kind("approval_policy")).toBe("mode");
    expect(kind("web_search")).toBe("other");
  });

  test("sort model first, keep booleans, and drop selects with nothing to choose", () => {
    const search = { id: "web_search", label: "Web search", type: "boolean" as const, currentValue: true };
    const empty = { id: "empty", label: "Empty", type: "select" as const, currentValue: "", options: [] };
    const sorted = sortAcpOptions([search, empty, options[1]!, options[0]!]);
    expect(sorted.map((option) => option.id)).toEqual(["model", "mode", "web_search"]);
    expect(sorted.map(acpOptionValue)).toEqual(["A", "Default", "Web search: On"]);
  });
});

describe("queued messages", () => {
  const item = (id: string, overrides: Partial<PendingInput>): PendingInput => ({
    id,
    mode: "queue",
    state: "pending",
    payload: { text: id },
    queueOrder: null,
    createdAt: 0,
    ...overrides,
  });

  test("a direct queue update discards older in-flight loads", () => {
    const version = createRequestVersion();
    const stale = version.begin();
    version.invalidate();
    expect(version.isCurrent(stale)).toBe(false);
    const fresh = version.begin();
    expect(version.isCurrent(stale)).toBe(false);
    expect(version.isCurrent(fresh)).toBe(true);
  });

  test("keep pending queue items in run order", () => {
    const items = [
      item("second", { queueOrder: 2 }),
      item("steer", { mode: "steer", queueOrder: 0 }),
      item("first", { queueOrder: 1 }),
      item("done", { state: "consumed", queueOrder: 0 }),
    ];
    expect(queuedMessages(items).map((entry) => entry.id)).toEqual(["first", "second"]);
  });
});

describe("search", () => {
  test("groups hits by chat, keeping the server's order", () => {
    const results = groupHits([
      { kind: "message", sessionId: "b", messageId: "m1", title: "B", role: "user", snippet: "one", updatedAt: 5 },
      { kind: "session", sessionId: "a", title: "A", projectDir: "/p", updatedAt: 3 },
      { kind: "message", sessionId: "b", messageId: "m2", title: "B", role: "assistant", snippet: "two", updatedAt: 9 },
      { kind: "message", sessionId: "b", messageId: "m3", title: "B", role: "user", snippet: "three", updatedAt: 1 },
    ]);
    expect(results.map((result) => result.sessionId)).toEqual(["b", "a"]);
    expect(results[0]?.snippets.map((snippet) => snippet.text)).toEqual(["one", "two"]);
    expect(results[0]?.updatedAt).toBe(9);
    expect(results[1]?.projectDir).toBe("/p");
  });

  test("snippets drop stored JSON but keep the words", () => {
    expect(cleanSnippet(String.raw`...[{"type":"content","content":"Fixed the bug, then ran tests\n"}]`)).toBe(
      "... Fixed the bug, then ran tests",
    );
    expect(cleanSnippet(`{"text":"deploy it, please"}`)).toBe("deploy it, please");
  });
});

describe("undo", () => {
  test("describes reverted files", () => {
    expect(describeUndo({ restored: ["a"], deleted: ["b"], skipped: [] })).toBe("2 files reverted.");
    expect(describeUndo({ restored: ["a"], deleted: [], skipped: ["c"] })).toBe("1 file reverted, 1 skipped.");
    expect(describeUndo({ restored: [], deleted: [], skipped: [] })).toBe("");
  });
});
