import { useEffect, useRef, useState } from "react";
import { EditProvider, File } from "@pierre/diffs/react";
import { Editor } from "@pierre/diffs/edit";
import type { EditorFactory } from "@pierre/diffs/edit";
import { Icon } from "@iconify/react";
import { toast } from "sonner";
import { Button } from "#shadcn/components/ui/button";
import { createWorkspaceClient } from "#api/WorkspaceClient";
import { useDiffsBaseOptions } from "./diffsOptions";
interface DiffsEditorPaneProps {
  filePath: string;
  initialContent: string;
  language?: string | null;
  onSaved?: () => void;
}

/**
 * Writable code editor backed by `@pierre/diffs` (`EditProvider` + `Editor` +
 * `<File edit>`). Same Shiki rendering as the read-only viewer and the diff
 * surfaces, so view/edit/diff share one pipeline.
 *
 * The component owns the active edit draft: `onEditChange` only observes it
 * (dirty flag + latest draft for Save) and never feeds it back through props.
 * Save writes the observed draft via `workspace.writeFile`; dirty indicator +
 * Cmd/Ctrl+S.
 *
 * Mount this component keyed by file path so each file gets a fresh editor.
 */
export function DiffsEditorPane({ filePath, initialContent, language, onSaved }: DiffsEditorPaneProps) {
  const base = useDiffsBaseOptions();
  const workspaceClient = createWorkspaceClient();
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const originalRef = useRef<string>(initialContent);
  const draftRef = useRef<string>(initialContent);
  const fileBasename = (() => {
    const segments = filePath.split(/[\\/]+/).filter(Boolean);
    return segments.at(-1) ?? filePath;
  })();

  // `language` is a hint; Shiki infers from the filename, so we don't force it.
  void language;
  const file = {
    name: fileBasename,
    contents: initialContent,
  };
  const options = {
    ...base,
    disableLineNumbers: false,
    overflow: "scroll" as const,
    stickyHeader: false,
  };
  const createEditor: EditorFactory<undefined, undefined> = (editorType, editorOptions, editStateKey) =>
    new Editor(editorType, editorOptions, editStateKey);
  const handleSave = async () => {
    if (!dirty || saving) {
      return;
    }
    setSaving(true);
    try {
      const text = draftRef.current;
      await workspaceClient.writeFile(filePath, text);
      originalRef.current = text;
      setDirty(false);
      onSaved?.();
    } catch (error) {
      console.error("[DiffsEditorPane] save failed", error);
      toast.error(`Failed to save ${fileBasename}`);
    }
    setSaving(false);
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const isSave = (event.metaKey || event.ctrlKey) && (event.key === "s" || event.key === "S");
      if (isSave) {
        event.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSave]);
  return (
    <div className="flex h-full min-h-0 flex-col bg-background" data-testid="diffs-editor-pane">
      <div className="flex h-8 shrink-0 items-center justify-between border-b px-3">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate font-medium text-foreground">{fileBasename}</span>
          {dirty && <span className="text-amber-500">● unsaved</span>}
        </div>
        <Button
          size="sm"
          variant="outline"
          className="h-6 px-2 text-xs"
          disabled={!dirty || saving}
          onClick={handleSave}
        >
          <Icon icon="lucide:save" className="mr-1 h-3 w-3" />
          {saving ? "Saving..." : "Save"}
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <EditProvider createEditor={createEditor}>
          <File
            file={file}
            options={options}
            edit
            disableWorkerPool
            onEditChange={(event) => {
              draftRef.current = event.file.contents;
              setDirty(event.file.contents !== originalRef.current);
            }}
            onEditComplete={() => "accept"}
            style={{
              height: "100%",
            }}
          />
        </EditProvider>
      </div>
    </div>
  );
}
