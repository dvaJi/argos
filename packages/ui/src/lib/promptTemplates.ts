import type { Prompt, SystemPrompt } from "@argos/shared/presenter";
import { normalizePromptTags } from "@argos/shared/promptTemplate";

export const ALL_CATEGORIES = "__all__";
export const UNCATEGORIZED_CATEGORY = "__uncategorized__";
export const ALL_TAGS = "__all_tags__";

export interface PromptTemplateFilters {
  search?: string;
  category?: string;
  tag?: string;
}

export type PromptTemplateSource = "custom" | "system";

export interface PromptTemplateOption {
  id: string;
  name: string;
  description: string;
  content: string;
  category?: string;
  tags?: Array<string>;
  source: PromptTemplateSource;
}

interface FilterablePromptTemplate {
  name: string;
  description: string;
  content?: string;
  category?: string;
  tags?: Array<string>;
}

export function parsePromptTagsInput(value: unknown): Array<string> {
  return normalizePromptTags(value);
}

export function formatPromptTagsInput(tags?: Array<string>): string {
  return normalizePromptTags(tags).join(", ");
}

export function getPromptCategory(prompt: Pick<Prompt, "category">): string {
  return prompt.category?.trim() ?? "";
}

export function collectPromptCategories(prompts: Array<Prompt>): Array<string> {
  const categories = new Set<string>();
  for (const prompt of prompts) {
    const category = getPromptCategory(prompt);
    if (category) {
      categories.add(category);
    }
  }
  return [...categories].sort((a, b) => a.localeCompare(b));
}

export function collectPromptTags(prompts: Array<Prompt>): Array<string> {
  const tags = new Set<string>();
  for (const prompt of prompts) {
    for (const tag of normalizePromptTags(prompt.tags)) {
      tags.add(tag);
    }
  }
  return [...tags].sort((a, b) => a.localeCompare(b));
}

function matchesPromptTemplate(template: FilterablePromptTemplate, filters: PromptTemplateFilters): boolean {
  const search = filters.search?.trim().toLowerCase() ?? "";
  const categoryFilter = filters.category ?? ALL_CATEGORIES;
  const tagFilter = filters.tag ?? ALL_TAGS;
  const category = template.category?.trim() ?? "";
  if (categoryFilter === UNCATEGORIZED_CATEGORY) {
    if (category) {
      return false;
    }
  } else if (categoryFilter !== ALL_CATEGORIES) {
    if (category.toLowerCase() !== categoryFilter.toLowerCase()) {
      return false;
    }
  }
  if (tagFilter !== ALL_TAGS) {
    const tags = normalizePromptTags(template.tags).map((tag) => tag.toLowerCase());
    if (!tags.includes(tagFilter.toLowerCase())) {
      return false;
    }
  }
  if (!search) {
    return true;
  }
  const haystack = [
    template.name,
    template.description,
    template.content ?? "",
    category,
    ...normalizePromptTags(template.tags),
  ]
    .join(" ")
    .toLowerCase();
  return search
    .split(/\s+/)
    .filter(Boolean)
    .every((token) => haystack.includes(token));
}

export function filterPromptTemplates(prompts: Array<Prompt>, filters: PromptTemplateFilters): Array<Prompt> {
  return prompts.filter((prompt) => matchesPromptTemplate(prompt, filters));
}

export function filterPromptTemplateOptions(
  options: Array<PromptTemplateOption>,
  filters: PromptTemplateFilters,
): Array<PromptTemplateOption> {
  const categoryFilter = filters.category ?? ALL_CATEGORIES;
  return options.filter((option) => {
    // Category filters only describe custom prompt templates; system prompts have no category.
    if (option.source === "system" && categoryFilter !== ALL_CATEGORIES) {
      return false;
    }
    return matchesPromptTemplate(option, filters);
  });
}

export function buildPromptTemplateOptions(
  customPrompts: Array<Prompt>,
  systemPrompts: Array<SystemPrompt>,
  options: {
    includeCustom?: boolean;
    includeSystem?: boolean;
    includeDisabled?: boolean;
  } = {},
): Array<PromptTemplateOption> {
  const includeCustom = options.includeCustom ?? true;
  const includeSystem = options.includeSystem ?? true;
  const includeDisabled = options.includeDisabled ?? false;
  const result: Array<PromptTemplateOption> = [];
  if (includeCustom) {
    for (const prompt of customPrompts) {
      if (!includeDisabled && prompt.enabled === false) {
        continue;
      }
      const content = prompt.content ?? "";
      if (!content.trim()) {
        continue;
      }
      const option: PromptTemplateOption = {
        id: `custom:${prompt.id}`,
        name: prompt.name,
        description: prompt.description ?? "",
        content,
        tags: normalizePromptTags(prompt.tags),
        source: "custom",
      };
      const category = getPromptCategory(prompt);
      if (category) {
        option.category = category;
      }
      result.push(option);
    }
  }
  if (includeSystem) {
    for (const prompt of systemPrompts) {
      const content = prompt.content ?? "";
      if (!content.trim()) {
        continue;
      }
      result.push({
        id: `system:${prompt.id}`,
        name: prompt.name,
        description: prompt.isDefault ? "Default system prompt" : "Saved system prompt",
        content,
        source: "system",
      });
    }
  }
  return result;
}

export function collectPromptTemplateCategories(options: Array<PromptTemplateOption>): Array<string> {
  const categories = new Set<string>();
  for (const option of options) {
    const category = option.category?.trim() ?? "";
    if (category) {
      categories.add(category);
    }
  }
  return [...categories].sort((a, b) => a.localeCompare(b));
}

export function collectPromptTemplateTags(options: Array<PromptTemplateOption>): Array<string> {
  const tags = new Set<string>();
  for (const option of options) {
    for (const tag of normalizePromptTags(option.tags)) {
      tags.add(tag);
    }
  }
  return [...tags].sort((a, b) => a.localeCompare(b));
}
