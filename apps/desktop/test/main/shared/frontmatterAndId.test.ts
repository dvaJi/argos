import { describe, expect, it } from "vitest";
import { parseFrontmatter, splitFrontmatter } from "@argos/shared/frontmatter";
import { randomId } from "@argos/shared/id";

describe("parseFrontmatter", () => {
  it("parses YAML frontmatter and returns the body", () => {
    const result = parseFrontmatter("---\nname: demo\ntags:\n  - a\n---\n# Title\nbody\n");
    expect(result.data).toEqual({ name: "demo", tags: ["a"] });
    expect(result.content).toBe("# Title\nbody\n");
  });

  it("handles CRLF line endings and a BOM", () => {
    const result = parseFrontmatter("\uFEFF---\r\nname: demo\r\n---\r\nbody");
    expect(result.data).toEqual({ name: "demo" });
    expect(result.content).toBe("body");
  });

  it("returns empty data when there is no frontmatter", () => {
    expect(parseFrontmatter("# Just markdown")).toEqual({ data: {}, content: "# Just markdown" });
    expect(parseFrontmatter("----\nnot: frontmatter")).toEqual({ data: {}, content: "----\nnot: frontmatter" });
  });

  it("treats empty or non-object frontmatter as empty data", () => {
    expect(parseFrontmatter("---\n---\nbody")).toEqual({ data: {}, content: "body" });
    expect(parseFrontmatter("---\njust a string\n---\nbody")).toEqual({ data: {}, content: "body" });
  });

  it("treats an unclosed block as all frontmatter", () => {
    expect(splitFrontmatter("---\nname: demo\n")).toEqual({ matter: "name: demo\n", content: "" });
  });

  it("only treats delimiter lines as frontmatter delimiters", () => {
    expect(parseFrontmatter("---not frontmatter\nbody")).toEqual({
      data: {},
      content: "---not frontmatter\nbody",
    });
    expect(splitFrontmatter("---\nname: demo\n---foo\nbody")).toEqual({
      matter: "name: demo\n---foo\nbody",
      content: "",
    });
    expect(parseFrontmatter("---\nname: demo\n---\n---foo\nbody")).toEqual({
      data: { name: "demo" },
      content: "---foo\nbody",
    });
    expect(splitFrontmatter("---\nname: demo\n---   \nbody")).toEqual({
      matter: "name: demo",
      content: "body",
    });
  });

  it("throws on invalid YAML", () => {
    expect(() => parseFrontmatter("---\nname: [unclosed\n---\nbody")).toThrow();
  });
});

describe("randomId", () => {
  it("returns URL-safe ids of the requested size", () => {
    expect(randomId()).toMatch(/^[\w-]{21}$/);
    expect(randomId(8)).toMatch(/^[\w-]{8}$/);
  });

  it("does not repeat", () => {
    const ids = new Set(Array.from({ length: 1000 }, () => randomId(12)));
    expect(ids.size).toBe(1000);
  });
});
