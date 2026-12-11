import { describe, expect, test } from "bun:test";
import type { Artifact } from "../../lib/artifacts";
import type { ChatMessage } from "../../lib/chatModel";
import { collectArtifacts, collectArtifactsFromParts, mergeArtifacts } from "./collectArtifacts";

const artifact = (identifier: string, content: string, updatedAt?: number): Artifact => ({
  identifier,
  title: identifier,
  type: "text/html",
  content,
  loading: false,
  updatedAt,
});

const message = (id: string, parts: ChatMessage["parts"], createdAt: number): ChatMessage => ({
  id,
  role: "assistant",
  text: "",
  parts,
  state: "done",
  createdAt,
});

describe("artifact catalog", () => {
  test("collects artifact parts and stamps them", () => {
    const parts = [
      { kind: "markdown" as const, text: "before" },
      { kind: "artifact" as const, artifact: artifact("a", "one") },
      { kind: "artifact" as const, artifact: artifact("b", "two") },
    ];
    expect(collectArtifactsFromParts(parts, 42)).toEqual([
      { ...artifact("a", "one"), updatedAt: 42 },
      { ...artifact("b", "two"), updatedAt: 42 },
    ]);
  });

  test("keeps one entry per identifier with the newest content, newest first", () => {
    const messages = [
      message("1", [{ kind: "artifact", artifact: artifact("a", "old") }], 10),
      message("2", [{ kind: "artifact", artifact: artifact("b", "other") }], 20),
      message("3", [{ kind: "artifact", artifact: artifact("a", "new") }], 30),
    ];
    expect(
      collectArtifacts(messages).map(({ identifier, content, updatedAt }) => ({ identifier, content, updatedAt })),
    ).toEqual([
      { identifier: "a", content: "new", updatedAt: 30 },
      { identifier: "b", content: "other", updatedAt: 20 },
    ]);
  });

  test("incoming versions win when merging live updates", () => {
    const merged = mergeArtifacts([artifact("a", "old", 1)], [artifact("a", "fresh", 2)]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ identifier: "a", content: "fresh", updatedAt: 2 });
  });

  test("artifacts without identifiers fall back to type + title", () => {
    const unnamed = { ...artifact("", "x"), title: "Same" };
    const other = { ...artifact("", "y"), title: "Other", type: "text/markdown" as const };
    expect(mergeArtifacts([unnamed, other], [])).toHaveLength(2);
    expect(mergeArtifacts([unnamed], [{ ...unnamed, content: "updated" }])[0]).toMatchObject({ content: "updated" });
  });
});
