/** Tool annotations as servers send them; every field is an untrusted hint. */
export interface ToolHints {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
}

/** Whether the server declares the tool destructive (and does not also call it read-only). */
export function declaresDestructive(hints: ToolHints | undefined): boolean {
  return hints?.destructiveHint === true && hints.readOnlyHint !== true;
}

/**
 * The permission a tool call needs, guessed from the tool name. Annotations
 * are untrusted, so they may only make a tool stricter: a tool the server
 * declares destructive never passes as a "read", whatever its name says.
 */
export function permissionTypeForTool(toolName: string, declaredDestructive = false): "read" | "write" {
  if (declaredDestructive) {
    return "write";
  }
  const lowerToolName = toolName.toLowerCase();

  // Read operations
  if (
    lowerToolName.includes("read") ||
    lowerToolName.includes("list") ||
    lowerToolName.includes("get") ||
    lowerToolName.includes("show") ||
    lowerToolName.includes("view") ||
    lowerToolName.includes("fetch") ||
    lowerToolName.includes("search") ||
    lowerToolName.includes("find") ||
    lowerToolName.includes("query") ||
    lowerToolName.includes("tree")
  ) {
    return "read";
  }

  // Write operations
  if (
    lowerToolName.includes("write") ||
    lowerToolName.includes("create") ||
    lowerToolName.includes("update") ||
    lowerToolName.includes("delete") ||
    lowerToolName.includes("modify") ||
    lowerToolName.includes("edit") ||
    lowerToolName.includes("remove") ||
    lowerToolName.includes("add") ||
    lowerToolName.includes("insert") ||
    lowerToolName.includes("save") ||
    lowerToolName.includes("execute") ||
    lowerToolName.includes("run") ||
    lowerToolName.includes("call") ||
    lowerToolName.includes("move") ||
    lowerToolName.includes("copy") ||
    lowerToolName.includes("mkdir") ||
    lowerToolName.includes("rmdir")
  ) {
    return "write";
  }

  // Default to write for safety (unknown operations require higher permissions)
  return "write";
}
