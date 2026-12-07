// A project's files and git changes, read through the daemon's `workspace.*` routes. The daemon
// only serves paths inside a registered workspace, so every read registers its project first.
import type { ArgosClient } from "./argos";

export type FileNode = { name: string; path: string; isDirectory: boolean };

export type GitChangeType =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "copied"
  | "untracked"
  | "ignored"
  | "unmerged";

export type GitChange = {
  path: string;
  relativePath: string;
  previousPath?: string | null;
  stagedStatus: string | null;
  unstagedStatus: string | null;
  type: GitChangeType;
};

export type GitState = {
  workspacePath: string;
  branch: string | null;
  ahead: number;
  behind: number;
  changes: Array<GitChange>;
};

const registered = new Map<ArgosClient, Set<string>>();

/**
 * Registers `root` as a workspace once per connection. Registering only adds access: it is
 * never undone here, since the desktop may use the same workspace.
 */
export async function ensureWorkspace(client: ArgosClient, root: string): Promise<void> {
  let roots = registered.get(client);
  if (!roots) {
    roots = new Set();
    registered.set(client, roots);
  }
  if (roots.has(root)) {
    return;
  }
  await client.route("workspace.register", { workspacePath: root, mode: "workspace" });
  roots.add(root);
}

/** Folders first, then files, each by name (case-insensitive); dot files last within each. */
export function sortNodes(nodes: Array<FileNode>): Array<FileNode> {
  const hidden = (node: FileNode) => (node.name.startsWith(".") ? 1 : 0);
  return [...nodes].sort(
    (a, b) =>
      Number(b.isDirectory) - Number(a.isDirectory) ||
      hidden(a) - hidden(b) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
}

export async function listDirectory(client: ArgosClient, root: string, path: string): Promise<Array<FileNode>> {
  await ensureWorkspace(client, root);
  const { nodes } = await client.route<{ nodes: Array<FileNode> }>("workspace.readDirectory", { path });
  return sortNodes(nodes.map(({ name, path: nodePath, isDirectory }) => ({ name, path: nodePath, isDirectory })));
}

export async function searchFiles(client: ArgosClient, root: string, query: string): Promise<Array<FileNode>> {
  await ensureWorkspace(client, root);
  const { nodes } = await client.route<{ nodes: Array<FileNode> }>("workspace.searchFiles", {
    workspacePath: root,
    query: query.trim(),
  });
  return nodes.map(({ name, path, isDirectory }) => ({ name, path, isDirectory }));
}

/** The file's text, or null when it is missing or not text. */
export async function readText(client: ArgosClient, root: string, path: string): Promise<string | null> {
  await ensureWorkspace(client, root);
  const { content, exists } = await client.route<{ content: string | null; exists: boolean }>(
    "workspace.readFileText",
    { path },
  );
  return exists ? content : null;
}

/** Git status of the project; null when it isn't a git repository. */
export async function fetchGitState(client: ArgosClient, root: string): Promise<GitState | null> {
  await ensureWorkspace(client, root);
  const { state } = await client.route<{ state: GitState | null }>("workspace.getGitStatus", { workspacePath: root });
  return state;
}

/** Staged and unstaged diff text of one file. */
export async function fetchFileDiff(
  client: ArgosClient,
  root: string,
  filePath: string,
): Promise<{ staged: string; unstaged: string } | null> {
  await ensureWorkspace(client, root);
  const { diff } = await client.route<{ diff: { staged: string; unstaged: string } | null }>("workspace.getGitDiff", {
    workspacePath: root,
    filePath,
  });
  return diff;
}

export const CHANGE_LETTER: Record<GitChangeType, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  copied: "C",
  untracked: "U",
  ignored: "I",
  unmerged: "!",
};

export type DiffLine = { kind: "add" | "remove" | "context" | "hunk" | "meta"; text: string };

/** Unified diff text as display lines; file headers (`diff --git`, `index`, `---`, `+++`) become meta. */
export function parseDiff(text: string): Array<DiffLine> {
  if (!text.trim()) {
    return [];
  }
  return text
    .replace(/\n$/, "")
    .split("\n")
    .map((line): DiffLine => {
      if (
        /^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename (from|to))/.test(line)
      ) {
        return { kind: "meta", text: line };
      }
      if (line.startsWith("@@")) {
        return { kind: "hunk", text: line };
      }
      if (line.startsWith("+")) {
        return { kind: "add", text: line.slice(1) };
      }
      if (line.startsWith("-")) {
        return { kind: "remove", text: line.slice(1) };
      }
      return { kind: "context", text: line.startsWith(" ") ? line.slice(1) : line };
    });
}

/** "+12 −3" for a diff's lines. */
export function diffStats(lines: Array<DiffLine>): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.kind === "add") {
      added += 1;
    } else if (line.kind === "remove") {
      removed += 1;
    }
  }
  return { added, removed };
}

/** The folder part of a path relative to the project ("src/lib" for "src/lib/a.ts"), or "". */
export function parentFolder(relativePath: string): string {
  const index = relativePath.replaceAll("\\", "/").lastIndexOf("/");
  return index === -1 ? "" : relativePath.slice(0, index);
}

/** The last segment of a path. */
export function fileName(path: string): string {
  const parts = path.replaceAll("\\", "/").split("/");
  return parts.findLast((part) => part.length > 0) ?? path;
}

/** Shown file text is cut here: phones choke on multi-megabyte text views. */
export const MAX_FILE_CHARS = 200_000;
