import type { Prompt } from "@argos/shared/presenter";
import { normalizePromptTags } from "@argos/shared/promptTemplate";

export const ALL_CATEGORIES = "__all__";
export const UNCATEGORIZED_CATEGORY = "__uncategorized__";
export const ALL_TAGS = "__all_tags__";

export interface PromptTemplateFilters {
  search?: string;
  category?: string;
  tag?: string;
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

export function filterPromptTemplates(prompts: Array<Prompt>, filters: PromptTemplateFilters): Array<Prompt> {
  const search = filters.search?.trim().toLowerCase() ?? "";
  const categoryFilter = filters.category ?? ALL_CATEGORIES;
  const tagFilter = filters.tag ?? ALL_TAGS;
  return prompts.filter((prompt) => {
    if (categoryFilter === UNCATEGORIZED_CATEGORY) {
      if (getPromptCategory(prompt)) {
        return false;
      }
    } else if (categoryFilter !== ALL_CATEGORIES) {
      if (getPromptCategory(prompt).toLowerCase() !== categoryFilter.toLowerCase()) {
        return false;
      }
    }
    if (tagFilter !== ALL_TAGS) {
      const tags = normalizePromptTags(prompt.tags).map((tag) => tag.toLowerCase());
      if (!tags.includes(tagFilter.toLowerCase())) {
        return false;
      }
    }
    if (!search) {
      return true;
    }
    const haystack = [
      prompt.name,
      prompt.description,
      prompt.content ?? "",
      getPromptCategory(prompt),
      ...normalizePromptTags(prompt.tags),
    ]
      .join(" ")
      .toLowerCase();
    return search
      .split(/\s+/)
      .filter(Boolean)
      .every((token) => haystack.includes(token));
  });
}
