import type { DisplayAssistantMessageBlock } from "#/components/chat/messageListItems";

/** Duration units for `formatActivityDuration` labels. */
export const DURATION_LABELS = {
  day: "d",
  hour: "h",
  minute: "m",
  second: "s",
} as const;

export const isReasoningBlock = (block: DisplayAssistantMessageBlock): boolean =>
  block.type === "reasoning_content" || block.type === "artifact-thinking";

/** What a tool call did, for summary lines ("Read 6 files · Ran 1 command"). */
export type ToolKind = "command" | "search" | "read" | "write" | "tool";

export const parseToolParams = (raw?: string): Record<string, unknown> => {
  if (!raw) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

export const firstString = (params: Record<string, unknown>, keys: Array<string>): string => {
  for (const key of keys) {
    const value = params[key];
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return "";
};

export const basename = (value: string): string => {
  const normalized = value.replaceAll("\\", "/").replace(/\/+$/, "");
  const index = normalized.lastIndexOf("/");
  return index >= 0 ? normalized.slice(index + 1) : normalized;
};

const COMMAND_TOOL_RE = /(bash|shell|terminal|run_command|powershell|exec)/i;
const SEARCH_TOOL_RE = /(grep|glob|search|find)/i;
const READ_TOOL_RE = /(read|view|list|image|fetch|get_file|ls\b)/i;
const WRITE_TOOL_RE = /(write|edit|patch|replace|remove|delete|create|move|copy|rename|mkdir)/i;

export const toolKind = (block: DisplayAssistantMessageBlock): ToolKind => {
  const name = block.tool_call?.name?.trim() || "tool";
  const command = firstString(parseToolParams(block.tool_call?.params), ["command", "cmd"]);
  if (COMMAND_TOOL_RE.test(name) || (command && /(run|exec|shell)/i.test(name))) {
    return "command";
  }
  // Writes first: `search_replace` / `find_and_replace` edit files.
  if (WRITE_TOOL_RE.test(name)) {
    return "write";
  }
  if (SEARCH_TOOL_RE.test(name)) {
    return "search";
  }
  if (READ_TOOL_RE.test(name)) {
    return "read";
  }
  return "tool";
};

/** The full path a tool call touched, if its params name one. */
export const toolPath = (block: DisplayAssistantMessageBlock): string =>
  firstString(parseToolParams(block.tool_call?.params), [
    "path",
    "filePath",
    "file_path",
    "file",
    "filename",
    "target",
  ]);

/** The file name (basename) a tool call touched, if any. */
export const toolFile = (block: DisplayAssistantMessageBlock): string => basename(toolPath(block));

/** The shell command a tool call ran, if any. */
export const toolCommand = (block: DisplayAssistantMessageBlock): string =>
  firstString(parseToolParams(block.tool_call?.params), ["command", "cmd"]);

/** Past-tense verb for a write-kind tool call. */
export const writeVerb = (block: DisplayAssistantMessageBlock): "Edited" | "Created" | "Removed" => {
  const name = block.tool_call?.name ?? "";
  if (/(remove|delete)/i.test(name)) {
    return "Removed";
  }
  if (/(create|write|mkdir)/i.test(name)) {
    return "Created";
  }
  return "Edited";
};
