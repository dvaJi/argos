import { useMemo } from "react";
import { processFile } from "@pierre/diffs";
import type { CodeViewDiffItem } from "@pierre/diffs";
import { CodeView } from "@pierre/diffs/react";
import { useDiffsBaseOptions } from "./diffsOptions";
interface DiffsPatchPaneProps {
  /** Unified diff text (e.g. `git diff` output) with any number of file diffs. */
  patch: string;
  diffStyle?: "split" | "unified";
  className?: string;
}
const PANE_LAYOUT = { paddingTop: 0, paddingBottom: 0, gap: 0 };
const toDiffItems = (patch: string): Array<CodeViewDiffItem> =>
  patch.split(/(?=^diff --git )/m).flatMap((segment, index) => {
    // Segments without hunks (e.g. "Binary files … differ") have nothing to show.
    const fileDiff = segment.includes("\n@@ ") ? processFile(segment) : undefined;
    return fileDiff ? [{ type: "diff" as const, id: String(index), fileDiff }] : [];
  });
/**
 * Renders every file of a patch in one scroll container. `CodeView` only puts
 * the lines near the viewport in the DOM: a workspace with a few large new
 * files is hundreds of thousands of lines, and rendering them all froze the app.
 */
export function DiffsPatchPane({ patch, diffStyle = "unified", className }: DiffsPatchPaneProps) {
  const base = useDiffsBaseOptions();
  const items = useMemo(() => toDiffItems(patch), [patch]);
  if (items.length === 0) {
    return (
      <div className={`px-4 py-3 text-xs text-muted-foreground ${className ?? ""}`} data-testid="diffs-patch-pane">
        No changes
      </div>
    );
  }
  return (
    <CodeView
      // Item ids are positions in the patch, so a new patch starts a new view.
      key={patch}
      items={items}
      options={{ ...base, diffStyle, stickyHeaders: true, layout: PANE_LAYOUT }}
      className={`diffs-patch-pane-host h-full min-h-0 w-full overflow-auto bg-background ${className ?? ""}`}
      disableWorkerPool
    />
  );
}
