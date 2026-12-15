import { describe, expect, it } from "vitest";
import { parseGeneratedPromptTemplate } from "@argos/shared/promptTemplate";
import type { Prompt } from "@argos/shared/presenter";
import {
  ALL_CATEGORIES,
  ALL_TAGS,
  UNCATEGORIZED_CATEGORY,
  collectPromptCategories,
  collectPromptTags,
  filterPromptTemplates,
  formatPromptTagsInput,
  parsePromptTagsInput,
} from "./promptTemplates";

const prompts: Array<Prompt> = [
  {
    id: "1",
    name: "Code Review",
    description: "Review a pull request",
    category: "Engineering",
    tags: ["code", "review"],
    content: "Review {{diff}} carefully",
  },
  {
    id: "2",
    name: "Meeting Notes",
    description: "Summarize a meeting",
    tags: ["writing"],
    content: "Summarize {{transcript}}",
  },
];

describe("prompt template filters", () => {
  it("parses and formats tags with dedupe", () => {
    expect(parsePromptTagsInput(" code, review, #Code ,, ")).toEqual(["code", "review"]);
    expect(formatPromptTagsInput(["code", "review"])).toBe("code, review");
  });

  it("collects categories and tags", () => {
    expect(collectPromptCategories(prompts)).toEqual(["Engineering"]);
    expect(collectPromptTags(prompts)).toEqual(["code", "review", "writing"]);
  });

  it("filters by search across fields, category and tag", () => {
    expect(filterPromptTemplates(prompts, { search: "pull request" }).map((p) => p.id)).toEqual(["1"]);
    expect(filterPromptTemplates(prompts, { search: "transcript" }).map((p) => p.id)).toEqual(["2"]);
    expect(filterPromptTemplates(prompts, { category: "Engineering" }).map((p) => p.id)).toEqual(["1"]);
    expect(filterPromptTemplates(prompts, { category: UNCATEGORIZED_CATEGORY }).map((p) => p.id)).toEqual(["2"]);
    expect(filterPromptTemplates(prompts, { tag: "Review" }).map((p) => p.id)).toEqual(["1"]);
    expect(filterPromptTemplates(prompts, { category: ALL_CATEGORIES, tag: ALL_TAGS }).length).toBe(2);
  });
});

describe("parseGeneratedPromptTemplate", () => {
  it("parses fenced JSON and normalizes tags/parameters", () => {
    const result = parseGeneratedPromptTemplate(`\`\`\`json
{
  "name": "Bug Triage",
  "description": "Triage a bug report",
  "category": "Engineering",
  "tags": ["debugging", "Debugging", " triage "],
  "content": "Analyze {{report}} and list {{steps}}.",
  "parameters": [
    { "name": "report", "description": "Bug report", "required": true },
    { "name": "steps", "description": "Reproduction steps" }
  ]
}
\`\`\``);
    expect(result).toEqual({
      name: "Bug Triage",
      description: "Triage a bug report",
      category: "Engineering",
      tags: ["debugging", "triage"],
      content: "Analyze {{report}} and list {{steps}}.",
      parameters: [
        { name: "report", description: "Bug report", required: true },
        { name: "steps", description: "Reproduction steps", required: true },
      ],
    });
  });

  it("rejects invalid responses", () => {
    expect(() => parseGeneratedPromptTemplate("not json")).toThrow();
    expect(() => parseGeneratedPromptTemplate('{"name":"x"}')).toThrow();
  });
});
