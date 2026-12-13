import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@iconify/react";
import { createWorkspaceClient } from "#api/WorkspaceClient";
import { useSidepanelStore, setDiffsSelection, toggleDiffsFileList } from "#/stores/ui/sidepanel";
import { DiffsPatchPane } from "./viewer/DiffsPatchPane";
import type { WorkspaceGitFileChange, WorkspaceGitState } from "@argos/shared/presenter";
interface LoadedPatch {
  path: string | null;
  patch?: string;
  omittedFiles?: number;
  failed?: boolean;
}
interface DiffsPanelProps {
  workspacePath: string | null;
}
const STATUS_ICON: Record<
  string,
  {
    icon: string;
    className: string;
  }
> = {
  added: {
    icon: "lucide:plus",
    className: "text-emerald-500",
  },
  modified: {
    icon: "lucide:pencil",
    className: "text-amber-500",
  },
  deleted: {
    icon: "lucide:minus",
    className: "text-red-500",
  },
  renamed: {
    icon: "lucide:arrow-right",
    className: "text-sky-500",
  },
  copied: {
    icon: "lucide:copy",
    className: "text-sky-500",
  },
  untracked: {
    icon: "lucide:question",
    className: "text-violet-500",
  },
  ignored: {
    icon: "lucide:eye-off",
    className: "text-muted-foreground",
  },
  unmerged: {
    icon: "lucide:alert-triangle",
    className: "text-red-500",
  },
};
const getStatusMeta = (change: WorkspaceGitFileChange) => STATUS_ICON[change.type] ?? STATUS_ICON.modified;
// Daemons up to 0.13 trim the patch, so its last newline may be missing.
const joinPatches = (...patches: Array<string>) =>
  patches.map((patch) => (patch && !patch.endsWith("\n") ? `${patch}\n` : patch)).join("");
const getBasename = (value: string) =>
  value
    .split(/[\\/]+/)
    .filter(Boolean)
    .pop() ?? value;
const normalizeSlashes = (value: string) => value.replaceAll("\\", "/");
const isAbsolutePath = (value: string) =>
  value.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith(String.raw`\\`);

// Selections arrive either absolute (sidebar list, markdown links) or
// workspace-relative (chat changed-files card). The daemon only accepts
// absolute file paths, so relative ones are joined onto the workspace root.
const toAbsoluteFilePath = (workspacePath: string, filePath: string) =>
  isAbsolutePath(filePath) ? filePath : `${workspacePath.replace(/[\\/]+$/, "")}/${filePath.replace(/^[\\/]+/, "")}`;
/**
 * Top-level sidepanel "Diffs" tab. Lists every changed file (from `getGitStatus`)
 * and renders its diff with `@pierre/diffs <PatchDiff>`, consuming the unified
 * patch text the presenter already returns. Selecting a file focuses its diff;
 * the default view shows the full staged + unstaged patch for the workspace.
 */
// Process-wide singleton; module scope keeps effect dependencies stable.
const workspaceClient = createWorkspaceClient();

export function DiffsPanel({ workspacePath }: DiffsPanelProps) {
  const sidepanelStore = useSidepanelStore();
  // Selection lives in the sidepanel store so chat links can open a file's diff.
  // `selectionReady` gates the patch load: the tab never loads the slow full-
  // workspace diff until a real selection exists (auto first-file or user click).
  const selectionReady = sidepanelStore.diffsSelectionReady && sidepanelStore.diffsSelectionWorkspace === workspacePath;
  const selectedPath =
    selectionReady && workspacePath && sidepanelStore.diffsSelectedPath !== null
      ? toAbsoluteFilePath(workspacePath, sidepanelStore.diffsSelectedPath)
      : null;
  const fileListVisible = sidepanelStore.diffsFileListVisible;
  const [state, setState] = useState<WorkspaceGitState | null>(null);
  const [patchFor, setPatchFor] = useState<LoadedPatch | null>(null);
  const currentPatch = patchFor?.path === selectedPath ? patchFor : null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Liveness flag flipped by the status effect; post-await state writes are
  // skipped once the effect is torn down so unmounted refreshes never write state.
  const statusLiveRef = useRef(false);
  const loadStatus = useCallback(async () => {
    if (!workspacePath) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const next = await workspaceClient.getGitStatus(workspacePath);
      if (!statusLiveRef.current) {
        return;
      }
      setState(next);
    } catch (error_) {
      console.error("[DiffsPanel] status failed", error_);
      if (!statusLiveRef.current) {
        return;
      }
      setError("Failed to load git status");
    }
    if (!statusLiveRef.current) {
      return;
    }
    setLoading(false);
  }, [workspacePath]);
  useEffect(() => {
    statusLiveRef.current = true;
    if (!workspacePath) {
      return;
    }
    let cancelled = false;
    let off: (() => void) | undefined;
    void (async () => {
      try {
        await workspaceClient.registerWorkspace(workspacePath);
        await workspaceClient.watchWorkspace(workspacePath);
      } catch (error) {
        console.error("[DiffsPanel] register/watch failed", error);
      }
      if (cancelled) {
        void workspaceClient.unwatchWorkspace(workspacePath);
        return;
      }
      off = workspaceClient.onInvalidated((payload) => {
        if (payload.workspacePath !== workspacePath) {
          return;
        }
        void loadStatus();
      });
      void loadStatus();
    })();
    return () => {
      cancelled = true;
      statusLiveRef.current = false;
      off?.();
      void workspaceClient.unwatchWorkspace(workspacePath);
    };
  }, [workspacePath, loadStatus]);

  // Load only an explicit or automatic selection for the current workspace.
  useEffect(() => {
    if (!selectionReady || !workspacePath) {
      return;
    }
    let cancelled = false;
    void workspaceClient
      .getGitDiff(workspacePath, selectedPath ?? undefined)
      .then((diff) => {
        if (!cancelled) {
          // The daemon answers null when git fails, e.g. because the diff is over its size limit.
          setPatchFor(
            diff
              ? { path: selectedPath, patch: joinPatches(diff.staged, diff.unstaged), omittedFiles: diff.omittedFiles }
              : { path: selectedPath, failed: true },
          );
        }
      })
      .catch((error) => {
        if (!cancelled) {
          console.error("[DiffsPanel] diff failed", error);
          setPatchFor({ path: selectedPath, failed: true });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedPath, selectionReady, workspacePath]);

  useEffect(() => {
    if (!selectionReady && workspacePath && state) {
      setDiffsSelection(state.changes[0]?.path ?? null, workspacePath);
    }
  }, [state, selectionReady, workspacePath]);

  const changes = state?.changes ?? [];
  if (!workspacePath) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
        No workspace selected
      </div>
    );
  }
  if (loading && !state) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Loading diffs...</div>
    );
  }
  if (error) {
    return <div className="flex h-full items-center justify-center text-sm text-muted-foreground">{error}</div>;
  }
  if (!state) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Not a git repository</div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col bg-background" data-testid="diffs-panel">
      <div className="flex h-9 shrink-0 items-center justify-between border-b px-3">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {changes.length > 0 && (
            <button
              type="button"
              className="-ml-1 flex size-6 items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground"
              aria-label={fileListVisible ? "Hide file list" : "Show file list"}
              aria-pressed={fileListVisible}
              title={fileListVisible ? "Hide file list" : "Show file list"}
              onClick={toggleDiffsFileList}
            >
              <Icon
                icon={fileListVisible ? "lucide:panel-left-close" : "lucide:panel-left-open"}
                className="h-3.5 w-3.5"
              />
            </button>
          )}
          <Icon icon="lucide:git-branch" className="h-3.5 w-3.5" />
          <span className="font-medium text-foreground">{state.branch ?? "HEAD"}</span>
          {(state.ahead > 0 || state.behind > 0) && (
            <span>
              {state.ahead > 0 && `↑${state.ahead}`} {state.behind > 0 && `↓${state.behind}`}
            </span>
          )}
        </div>
        <span className="text-xs text-muted-foreground">{changes.length} changes</span>
      </div>

      {changes.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground">
          No changes
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <aside className={`w-48 shrink-0 overflow-auto border-r ${fileListVisible ? "" : "hidden"}`}>
            <button
              type="button"
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-accent ${selectedPath === null ? "bg-accent font-medium text-foreground" : "text-muted-foreground"}`}
              onClick={() => setDiffsSelection(null, workspacePath)}
            >
              <Icon icon="lucide:layers" className="h-3.5 w-3.5" />
              All changes
            </button>
            {changes.map((change) => {
              const meta = getStatusMeta(change);
              const active = selectedPath !== null && normalizeSlashes(change.path) === normalizeSlashes(selectedPath);
              return (
                <button
                  key={change.path}
                  type="button"
                  className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-accent ${active ? "bg-accent font-medium text-foreground" : "text-muted-foreground"}`}
                  title={change.relativePath}
                  onClick={() => setDiffsSelection(change.path, workspacePath)}
                >
                  <Icon icon={meta.icon} className={`h-3.5 w-3.5 shrink-0 ${meta.className}`} />
                  <span className="truncate">{getBasename(change.relativePath)}</span>
                </button>
              );
            })}
          </aside>

          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {!selectionReady || !currentPatch ? (
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Loading...</div>
            ) : currentPatch.failed ? (
              <div className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
                {selectedPath === null
                  ? "Couldn't load all changes. They may be too large to show together; pick a file from the list."
                  : "Couldn't load this diff. It may be too large to show."}
              </div>
            ) : (
              <>
                {!!currentPatch.omittedFiles && (
                  <div className="shrink-0 border-b px-4 py-2 text-xs text-muted-foreground">
                    {currentPatch.omittedFiles === 1
                      ? "1 new file is not shown because the diff would be too large."
                      : `${currentPatch.omittedFiles} new files are not shown because the diff would be too large.`}
                  </div>
                )}
                {(currentPatch.patch || !currentPatch.omittedFiles) && (
                  <div className="min-h-0 flex-1">
                    <DiffsPatchPane patch={currentPatch.patch ?? ""} />
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
