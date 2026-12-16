export interface GeneratedPromptTemplateParameter {
  name: string;
  description: string;
  required: boolean;
}

export interface GeneratedPromptTemplate {
  name: string;
  description: string;
  category: string;
  tags: Array<string>;
  content: string;
  parameters: Array<GeneratedPromptTemplateParameter>;
}

export interface PromptTemplateGenerationMessage {
  role: "system" | "user";
  content: string;
}

export const PROMPT_TEMPLATE_GENERATION_SYSTEM_PROMPT = `You are an expert prompt engineer. Turn the user's rough intent into a reusable, well-structured prompt template.

Return ONLY strict JSON (no markdown fences, no commentary) with this exact shape:
{
  "name": "Short template name",
  "description": "One sentence describing when to use this template",
  "category": "A single short category label",
  "tags": ["tag-one", "tag-two"],
  "content": "The prompt text with {{variableName}} placeholders where inputs vary",
  "parameters": [
    { "name": "variableName", "description": "What this input is", "required": true }
  ]
}

Requirements:
- Write clear role/context, instructions, constraints, and a concrete output format in the content.
- Use {{variableName}} placeholders for dynamic inputs, and define every placeholder in parameters.
- Keep parameters minimal and purposeful; use camelCase names without spaces.
- The user will edit the result before saving, so make it specific and immediately useful.`;

/** Normalize tags from an array, comma/newline separated string, or unknown value. */
export function normalizePromptTags(value: unknown): Array<string> {
  const raw = typeof value === "string" ? value.split(/[,\n]/) : Array.isArray(value) ? value : [];
  const seen = new Set<string>();
  const tags: Array<string> = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      continue;
    }
    const tag = item.trim().replace(/^#+/, "").trim();
    if (!tag) {
      continue;
    }
    const key = tag.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    tags.push(tag);
  }
  return tags;
}

export function buildPromptTemplateGenerationMessages(intent: string): Array<PromptTemplateGenerationMessage> {
  return [
    {
      role: "system",
      content: PROMPT_TEMPLATE_GENERATION_SYSTEM_PROMPT,
    },
    {
      role: "user",
      content: `Create a prompt template for this intent:\n${intent.trim()}`,
    },
  ];
}

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  const withoutFences = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  if (withoutFences.startsWith("{") && withoutFences.endsWith("}")) {
    return withoutFences;
  }
  const start = withoutFences.indexOf("{");
  const end = withoutFences.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return withoutFences.slice(start, end + 1);
  }
  return withoutFences;
}

/** Parse and validate the model's JSON response for a generated template. */
export function parseGeneratedPromptTemplate(raw: string): GeneratedPromptTemplate {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(raw));
  } catch {
    throw new Error("AI returned an invalid prompt template (expected JSON).");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("AI returned an invalid prompt template.");
  }
  const record = parsed as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const content = typeof record.content === "string" ? record.content.trim() : "";
  if (!name || !content) {
    throw new Error("AI returned a prompt template without a name or content.");
  }
  const description = typeof record.description === "string" ? record.description.trim() : "";
  const category = typeof record.category === "string" ? record.category.trim() : "";
  const tags = normalizePromptTags(record.tags);
  const rawParameters = Array.isArray(record.parameters) ? record.parameters : [];
  const parameters: Array<GeneratedPromptTemplateParameter> = [];
  const seenNames = new Set<string>();
  for (const entry of rawParameters) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const param = entry as Record<string, unknown>;
    const paramName = typeof param.name === "string" ? param.name.trim() : "";
    if (!paramName || seenNames.has(paramName)) {
      continue;
    }
    seenNames.add(paramName);
    parameters.push({
      name: paramName,
      description: typeof param.description === "string" ? param.description.trim() : "",
      required: typeof param.required === "boolean" ? param.required : true,
    });
  }
  return {
    name,
    description,
    category,
    tags,
    content,
    parameters,
  };
}
