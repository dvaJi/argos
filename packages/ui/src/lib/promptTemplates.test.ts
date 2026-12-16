import { describe, expect, it } from "vitest";
import { parseGeneratedPromptTemplate } from "@argos/shared/promptTemplate";
import type { Prompt, SystemPrompt } from "@argos/shared/presenter";
import {
  ALL_CATEGORIES,
  ALL_TAGS,
  UNCATEGORIZED_CATEGORY,
  buildPromptTemplateOptions,
  collectPromptCategories,
  collectPromptTags,
  collectPromptTemplateCategories,
  collectPromptTemplateTags,
  filterPromptTemplateOptions,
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

  it("builds and filters unified custom/system template options", () => {
    const customPrompts: Array<Prompt> = [
      ...prompts,
      { id: "3", name: "Disabled", description: "Off", content: "Hidden", enabled: false },
      { id: "4", name: "Empty", description: "No content", content: "  " },
    ];
    const systemPrompts: Array<SystemPrompt> = [
      { id: "default", name: "Default", content: "Be helpful", isDefault: true },
      { id: "empty", name: "Empty", content: "" },
    ];
    const options = buildPromptTemplateOptions(customPrompts, systemPrompts);
    expect(options.map((option) => option.id)).toEqual(["custom:1", "custom:2", "system:default"]);
    expect(collectPromptTemplateCategories(options)).toEqual(["Engineering"]);
    expect(collectPromptTemplateTags(options)).toEqual(["code", "review", "writing"]);
    expect(filterPromptTemplateOptions(options, { search: "review" }).map((option) => option.id)).toEqual(["custom:1"]);
    expect(filterPromptTemplateOptions(options, { tag: "Writing" }).map((option) => option.id)).toEqual(["custom:2"]);
    expect(
      filterPromptTemplateOptions(options, { category: UNCATEGORIZED_CATEGORY }).map((option) => option.id),
    ).toEqual(["custom:2"]);
    expect(
      buildPromptTemplateOptions(customPrompts, systemPrompts, {
        includeSystem: false,
        includeDisabled: true,
      }).map((option) => option.id),
    ).toEqual(["custom:1", "custom:2", "custom:3"]);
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
