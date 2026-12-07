// ACP `elicitation/create` prompts, answerable from the phone. Mirrors the desktop
// chat overlay (packages/ui ChatToolInteractionOverlay + lib/elicitationOptions): the same
// payload parsing, field kinds and answer encoding, so both clients send identical content.

export type ElicitationOption = { value: string; label: string };

export type ElicitationField = {
  key: string;
  label: string;
  description: string | null;
  required: boolean;
  /** `text` covers strings, numbers and comma-separated free-text arrays. */
  kind: "text" | "number" | "integer" | "boolean" | "choice" | "multi_choice" | "list";
  options: Array<ElicitationOption>;
};

export type Elicitation =
  | { mode: "form"; title: string | null; message: string | null; fields: Array<ElicitationField> }
  | { mode: "url"; title: string | null; message: string | null; url: string };

export type ElicitationValue = string | boolean | Array<string>;
export type ElicitationContent = Record<string, string | number | boolean | Array<string>>;

type EnumShape = { type?: string; enum?: unknown; enumNames?: unknown; oneOf?: unknown; anyOf?: unknown };
type PropertyShape = EnumShape & { title?: unknown; description?: unknown; items?: EnumShape };

function optionsFrom(shape: EnumShape | undefined): Array<ElicitationOption> | null {
  if (!shape) {
    return null;
  }
  if (Array.isArray(shape.enum)) {
    const names = Array.isArray(shape.enumNames) ? shape.enumNames : [];
    return shape.enum.map((value, index) => ({
      value: String(value),
      label: typeof names[index] === "string" ? names[index] : String(value),
    }));
  }
  const entries = Array.isArray(shape.oneOf) ? shape.oneOf : Array.isArray(shape.anyOf) ? shape.anyOf : null;
  if (!entries) {
    return null;
  }
  const options = (entries as Array<{ const?: unknown; title?: unknown }>)
    .filter((entry) => entry && entry.const !== undefined)
    .map((entry) => ({
      value: String(entry.const),
      label: typeof entry.title === "string" && entry.title ? entry.title : String(entry.const),
    }));
  return options.length > 0 ? options : null;
}

function toField(key: string, prop: PropertyShape, required: boolean): ElicitationField {
  const title = typeof prop.title === "string" ? prop.title.trim() : "";
  const description = typeof prop.description === "string" ? prop.description.trim() : "";
  const base = { key, label: title || key, description: description || null, required, options: [] };
  if (prop.type === "boolean") {
    return { ...base, kind: "boolean" };
  }
  if (prop.type === "array") {
    const options = optionsFrom(prop.items);
    return options ? { ...base, kind: "multi_choice", options } : { ...base, kind: "list" };
  }
  const options = optionsFrom(prop);
  if (options) {
    return { ...base, kind: "choice", options };
  }
  if (prop.type === "number" || prop.type === "integer") {
    return { ...base, kind: prop.type };
  }
  return { ...base, kind: "text" };
}

/** Parses a block's `extra.elicitationPayload`; null when it is missing or unreadable. */
export function parseElicitation(raw: unknown): Elicitation | null {
  if (typeof raw !== "string" || !raw.trim()) {
    return null;
  }
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
  const title = text(payload.title);
  const message = text(payload.message);
  if (payload.mode === "url") {
    return { mode: "url", title, message, url: text(payload.url) ?? "" };
  }
  const properties =
    payload.properties && typeof payload.properties === "object"
      ? (payload.properties as Record<string, PropertyShape>)
      : {};
  const required = new Set(Array.isArray(payload.required) ? (payload.required as Array<string>) : []);
  const fields = Object.entries(properties).map(([key, prop]) => toField(key, prop ?? {}, required.has(key)));
  return { mode: "form", title, message, fields };
}

function isAnswered(field: ElicitationField, value: ElicitationValue | undefined): boolean {
  if (field.kind === "boolean") {
    return typeof value === "boolean";
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  return typeof value === "string" && value.trim().length > 0;
}

function isNumberField(field: ElicitationField): boolean {
  return field.kind === "number" || field.kind === "integer";
}

/** Labels of number fields holding text that isn't a number (it would be left out of the answer). */
export function invalidFields(
  fields: Array<ElicitationField>,
  values: Record<string, ElicitationValue>,
): Array<string> {
  return fields.flatMap((field) => {
    const value = values[field.key];
    const invalid =
      isNumberField(field) && typeof value === "string" && value.trim() !== "" && !Number.isFinite(Number(value));
    return invalid ? [field.label] : [];
  });
}

/** Labels of required fields that still need an answer. */
export function missingFields(
  fields: Array<ElicitationField>,
  values: Record<string, ElicitationValue>,
): Array<string> {
  const invalid = new Set(invalidFields(fields, values));
  return fields.flatMap((field) =>
    field.required && !invalid.has(field.label) && !isAnswered(field, values[field.key]) ? [field.label] : [],
  );
}

/** Encodes form values the way the desktop does (typed numbers, booleans, arrays). */
export function buildContent(
  fields: Array<ElicitationField>,
  values: Record<string, ElicitationValue>,
): ElicitationContent {
  const content: ElicitationContent = {};
  for (const field of fields) {
    const value = values[field.key];
    if (value === undefined) {
      continue;
    }
    if (field.kind === "boolean") {
      content[field.key] = value === true;
    } else if (Array.isArray(value)) {
      if (value.length > 0) {
        content[field.key] = value;
      }
    } else if (typeof value === "string" && value.trim()) {
      if (isNumberField(field)) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) {
          content[field.key] = field.kind === "integer" ? Math.trunc(parsed) : parsed;
        }
      } else if (field.kind === "list") {
        const list = value
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean);
        if (list.length > 0) {
          content[field.key] = list;
        }
      } else {
        content[field.key] = value;
      }
    }
  }
  return content;
}
