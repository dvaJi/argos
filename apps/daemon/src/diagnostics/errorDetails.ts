import { unsafeCoerce } from "@argos/shared/lib/coerce";

/**
 * Turns a thrown value into the extra detail an issue report needs: JSON-RPC
 * code and data (ACP agents report HTTP failures this way), ACP stderr, the
 * cause chain, and the stack. Error blocks only show `error.message`; this is
 * what gets stored next to it in the message metadata.
 */

const MAX_DETAILS_CHARS = 8000;

function stringify(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function describeErrorDetails(error: unknown): string {
  const sections: Array<string> = [];
  let current: unknown = error;
  for (let depth = 0; current != null && depth < 4; depth++) {
    const prefix = depth === 0 ? "" : "Caused by: ";
    if (current instanceof Error) {
      const record = current as Error & { code?: unknown; data?: unknown; acpStderr?: unknown; cause?: unknown };
      if (record.code !== undefined) {
        sections.push(`${prefix}code: ${stringify(record.code)}`);
      }
      if (record.data !== undefined) {
        sections.push(`${prefix}data: ${stringify(record.data)}`);
      }
      if (typeof record.acpStderr === "string" && record.acpStderr.trim()) {
        sections.push(`${prefix}agent stderr:\n${record.acpStderr.trim()}`);
      }
      sections.push(`${prefix}${record.stack ?? `${record.name}: ${record.message}`}`);
      current = record.cause;
    } else if (typeof current === "object") {
      sections.push(`${prefix}${stringify(current)}`);
      current = null;
    } else {
      sections.push(`${prefix}${String(current)}`);
      current = null;
    }
  }
  const text = sections.join("\n\n");
  return text.length > MAX_DETAILS_CHARS ? `${text.slice(0, MAX_DETAILS_CHARS)}\n… [truncated]` : text;
}

/**
 * The blocks to store for a failed turn: whatever streamed, plus an error
 * block at the end. Without it, a turn that failed after partial output shows
 * no error (and no "Report issue" button) once the page reloads.
 */
export function withErrorBlock<T>(blocks: Array<T>, message: string): Array<T> {
  const last = unsafeCoerce<{ type?: unknown } | undefined>(blocks.at(-1));
  if (last?.type === "error") {
    return blocks;
  }
  const errorBlock = { type: "error", content: message, status: "error", timestamp: Date.now() };
  return [...blocks, unsafeCoerce<T>(errorBlock)];
}
