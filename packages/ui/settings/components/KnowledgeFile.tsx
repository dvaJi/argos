import { useState, useEffect, useRef, useReducer } from "react";
import { Icon } from "@iconify/react";
import { Button } from "#shadcn/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "#shadcn/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "#shadcn/components/ui/tooltip";
import { toast } from "#/components/use-toast";
import { ScrollArea } from "#shadcn/components/ui/scroll-area";
import { Input } from "#shadcn/components/ui/input";
import { createKnowledgeClient } from "#api/KnowledgeClient";
import { copyRuntimeText, getRuntimePathForFile } from "#api/runtime";
import type { ArgosEventPayload } from "@argos/shared-contracts/events";
import type { knowledgeFileUpdatedEvent } from "@argos/shared-contracts/events";
import KnowledgeFileItem from "./KnowledgeFileItem";
import type { BuiltinKnowledgeConfig, KnowledgeFileMessage } from "@argos/shared/presenter";
const knowledgeClient = createKnowledgeClient();
const defaultSupported = ["txt", "md", "markdown", "docx", "pptx", "pdf"];
interface KnowledgeFileProps {
  builtinKnowledgeDetail: BuiltinKnowledgeConfig;
  onHideKnowledgeFile: () => void;
}
type KnowledgeSearchState = {
  open: boolean;
  loading: boolean;
  key: string;
  result: Array<any>;
  copyId: string;
};
type KnowledgeSearchAction =
  | { type: "OPEN" }
  | { type: "SET_OPEN"; value: boolean }
  | { type: "SET_KEY"; value: string }
  | { type: "SET_LOADING"; value: boolean }
  | { type: "SET_RESULT"; value: Array<any> }
  | { type: "SET_COPY_ID"; value: string };
const initialKnowledgeSearch: KnowledgeSearchState = {
  open: false,
  loading: false,
  key: "",
  result: [],
  copyId: "",
};
const knowledgeSearchReducer = (state: KnowledgeSearchState, action: KnowledgeSearchAction): KnowledgeSearchState => {
  switch (action.type) {
    case "OPEN":
      return { open: true, loading: false, key: "", result: [], copyId: "" };
    case "SET_OPEN":
      return { ...state, open: action.value };
    case "SET_KEY":
      return { ...state, key: action.value };
    case "SET_LOADING":
      return { ...state, loading: action.value };
    case "SET_RESULT":
      return { ...state, result: action.value };
    case "SET_COPY_ID":
      return { ...state, copyId: action.value };
  }
};
export default function KnowledgeFile({ builtinKnowledgeDetail, onHideKnowledgeFile }: KnowledgeFileProps) {
  const [fileList, setFileList] = useState<Array<KnowledgeFileMessage>>([]);
  const [acceptExts, setAcceptExts] = useState<Array<string>>([]);
  const [search, dispatchSearch] = useReducer(knowledgeSearchReducer, initialKnowledgeSearch);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Liveness flag flipped by the load effect; post-await state writes are skipped
  // once the effect is torn down so unmounted loads never write state.
  const loadLiveRef = useRef(false);
  const ctrlBtn = (() => {
    if (fileList.length > 0) {
      if (fileList.some((f) => f.status === "processing")) {
        return "processing";
      }
      if (fileList.some((f) => f.status === "paused")) {
        return "paused";
      }
    }
    return null;
  })();
  const loadList = async () => {
    const list = (await knowledgeClient.listFiles(builtinKnowledgeDetail.id)) || [];
    if (!loadLiveRef.current) {
      return;
    }
    setFileList(list);
  };
  const loadSupportedExtensions = async () => {
    try {
      const extensions = await knowledgeClient.getSupportedFileExtensions();
      if (!loadLiveRef.current) {
        return;
      }
      const uniqueExts = extensions.filter((ext: string) => !defaultSupported.includes(ext));
      setAcceptExts([...defaultSupported, ...uniqueExts]);
    } catch {
      if (!loadLiveRef.current) {
        return;
      }
      setAcceptExts([...defaultSupported]);
    }
  };
  const toggleStatus = async (run: boolean) => {
    if (run) {
      await knowledgeClient.resumeAllPausedTasks(builtinKnowledgeDetail.id);
    } else {
      await knowledgeClient.pauseAllRunningTasks(builtinKnowledgeDetail.id);
    }
    loadList();
  };
  const handleFileUpload = async (files: Array<File>) => {
    for (const file of files) {
      try {
        const path = getRuntimePathForFile(file);
        const validationResult = await knowledgeClient.validateFile(path);
        if (!validationResult.isSupported) {
          toast({
            title: `"${file.name}" upload error`,
            description: validationResult.error,
            variant: "destructive",
            duration: 3000,
          });
          continue;
        }
        const result = await knowledgeClient.addFile(builtinKnowledgeDetail.id, path);
        if (result.error) {
          toast({
            title: `${file.name} upload error`,
            description: result.error,
            variant: "destructive",
            duration: 3000,
          });
          continue;
        }
        const data = result.data;
        if (data) {
          const existing = fileList.find((f) => f.id === data.id);
          if (!existing) {
            setFileList((prev) => [data, ...prev]);
          }
        }
      } catch (error) {
        toast({
          title: `${file.name} upload error`,
          description: (error as Error).message,
          variant: "destructive",
          duration: 3000,
        });
      }
    }
  };
  const handleChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (files && files.length > 0) {
      await handleFileUpload(Array.from(files));
    }
  };
  const handleDrop = async (e: React.DragEvent) => {
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      await handleFileUpload(Array.from(e.dataTransfer.files));
    }
  };
  const deleteFile = async (fileId: string) => {
    await knowledgeClient.deleteFile(builtinKnowledgeDetail.id, fileId);
    toast({
      title: "Deleted successfully",
      duration: 3000,
    });
    loadList();
  };
  const reAddFile = async (file: KnowledgeFileMessage) => {
    const result = await knowledgeClient.reAddFile(builtinKnowledgeDetail.id, file.id);
    setFileList((prev) =>
      prev.map((f) =>
        f.id === file.id
          ? {
              ...f,
              status: "processing",
            }
          : f,
      ),
    );
    if (result.error) {
      toast({
        title: `${file.name} upload error`,
        description: result.error,
        variant: "destructive",
        duration: 3000,
      });
    }
  };
  const handleSearch = async () => {
    if (!search.key) {
      return;
    }
    dispatchSearch({ type: "SET_COPY_ID", value: "" });
    dispatchSearch({ type: "SET_LOADING", value: true });
    try {
      const res = await knowledgeClient.similarityQuery(builtinKnowledgeDetail.id, search.key);
      dispatchSearch({ type: "SET_RESULT", value: res || [] });
    } catch {
      toast({
        title: "Search failed",
        variant: "destructive",
        duration: 3000,
      });
      dispatchSearch({ type: "SET_RESULT", value: [] });
    }
    dispatchSearch({ type: "SET_LOADING", value: false });
  };
  const handleCopy = (content: string, id: string) => {
    dispatchSearch({ type: "SET_COPY_ID", value: id });
    copyRuntimeText(content);
  };
  const openSearchDialog = () => {
    dispatchSearch({ type: "OPEN" });
  };
  useEffect(() => {
    loadLiveRef.current = true;
    void Promise.resolve().then(() => {
      void loadList();
      void loadSupportedExtensions();
    });
    const unsubscribe = window.argos?.on?.(
      "knowledge.fileUpdated",
      (payload: ArgosEventPayload<typeof knowledgeFileUpdatedEvent.name>) => {
        const data = payload?.file;
        if (!data) {
          return;
        }
        setFileList((prev) =>
          prev.map((f) =>
            f.id === data.id
              ? {
                  ...f,
                  ...data,
                }
              : f,
          ),
        );
      },
    );
    return () => {
      loadLiveRef.current = false;
      unsubscribe?.();
    };
  }, [loadList, loadSupportedExtensions]);
  return (
    <div className="w-full h-full flex flex-col gap-1.5 p-2">
      <KnowledgeFileHeader
        description={builtinKnowledgeDetail.description}
        modelId={builtinKnowledgeDetail.embedding.modelId}
        ctrlState={ctrlBtn}
        onResumeAll={() => toggleStatus(true)}
        onPauseAll={() => toggleStatus(false)}
        onOpenSearch={openSearchDialog}
        onHide={onHideKnowledgeFile}
      />

      <div className="bg-card border border-border rounded-lg px-4 pb-2">
        <div className="text-sm p-2">
          Files
          <span className="text-xs px-2 py-0.5 rounded-md ml-2 bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400">
            {fileList.length}
          </span>
        </div>
        <div className="flex flex-col gap-2">
          <FileUploadZone
            acceptExts={acceptExts}
            fileInputRef={fileInputRef}
            onFileChange={handleChange}
            onDrop={handleDrop}
          />
          {fileList.map((file) => (
            <KnowledgeFileItem
              key={file.id}
              file={file}
              onDelete={() => deleteFile(file.id)}
              onReAdd={() => reAddFile(file)}
            />
          ))}
        </div>
      </div>

      <KnowledgeSearchDialog
        search={search}
        onSearchOpenChange={(open) => dispatchSearch({ type: "SET_OPEN", value: open })}
        onSearchKeyChange={(value) => dispatchSearch({ type: "SET_KEY", value })}
        onClearSearchKey={() => dispatchSearch({ type: "SET_KEY", value: "" })}
        onSearch={() => void handleSearch()}
        onCopy={handleCopy}
      />
    </div>
  );
}
const KnowledgeFileHeader = ({
  description,
  modelId,
  ctrlState,
  onResumeAll,
  onPauseAll,
  onOpenSearch,
  onHide,
}: {
  description: string;
  modelId: string;
  ctrlState: "processing" | "paused" | null;
  onResumeAll: () => void;
  onPauseAll: () => void;
  onOpenSearch: () => void;
  onHide: () => void;
}) => (
  <div className="flex flex-row justify-between items-center gap-2">
    <div className="flex flex-row items-center gap-2">
      <Icon icon="lucide:book-marked" className="w-4 h-4 text-muted-foreground" />
      <span className="text-sm font-bold">
        {description}
        <span className="text-xs px-2 py-0.5 rounded-md ml-2 bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400">
          {modelId}
        </span>
      </span>
    </div>
    <div className="flex flex-row gap-2 shrink-0">
      {ctrlState === "paused" && (
        <Button variant="outline" size="sm" onClick={onResumeAll} title="Resume all paused tasks">
          <Icon icon="lucide:play" className="w-4 h-4 text-green-500" />
        </Button>
      )}
      {ctrlState === "processing" && (
        <Button variant="outline" size="sm" onClick={onPauseAll} title="Pause all running tasks">
          <Icon icon="lucide:pause" className="w-4 h-4 text-yellow-500" />
        </Button>
      )}
      <Button variant="outline" size="sm" onClick={onOpenSearch}>
        <Icon icon="lucide:search" className="w-4 h-4" />
      </Button>
      <Button variant="outline" size="sm" onClick={onHide}>
        <Icon icon="lucide:corner-down-left" className="w-4 h-4" />
        Back
      </Button>
    </div>
  </div>
);
const FileUploadZone = ({
  acceptExts,
  fileInputRef,
  onFileChange,
  onDrop,
}: {
  acceptExts: Array<string>;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onFileChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  onDrop: (e: React.DragEvent) => void;
}) => (
  <>
    <label htmlFor="upload">
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          onDrop(e);
        }}
        className="h-20 border border-border rounded-lg text-muted-foreground hover:bg-muted/0 transition-colors"
      >
        <div className="flex flex-col items-center justify-center h-full gap-2">
          <div className="flex items-center gap-1">
            <Icon icon="lucide:file-up" className="w-4 h-4" />
            <span className="text-sm">Drag files here or click to upload</span>
          </div>
          <div className="flex items-center gap-1">
            <Icon icon="lucide:clipboard" className="w-4 h-4" />
            <span className="text-sm" title={acceptExts.join(", ")}>
              Supports: {acceptExts.slice(0, 5).join(", ")} ({acceptExts.length} types)
            </span>
          </div>
        </div>
      </div>
    </label>
    <input
      ref={fileInputRef}
      multiple
      type="file"
      id="upload"
      onChange={onFileChange}
      accept={acceptExts.map((ext) => "." + ext).join(",")}
      className="hidden"
    />
  </>
);
const KnowledgeSearchDialog = ({
  search,
  onSearchOpenChange,
  onSearchKeyChange,
  onClearSearchKey,
  onSearch,
  onCopy,
}: {
  search: KnowledgeSearchState;
  onSearchOpenChange: (open: boolean) => void;
  onSearchKeyChange: (value: string) => void;
  onClearSearchKey: () => void;
  onSearch: () => void;
  onCopy: (content: string, id: string) => void;
}) => (
  <Dialog open={search.open} onOpenChange={onSearchOpenChange}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Search Knowledge Base</DialogTitle>
      </DialogHeader>
      <div className="flex w-full items-center gap-1 relative">
        <Input
          value={search.key}
          onChange={(e) => onSearchKeyChange(e.target.value)}
          placeholder="Enter search query"
        />
        {search.key && (
          <Button
            size="sm"
            variant="ghost"
            className="absolute right-16 text-xs text-muted-foreground rounded-full w-6 h-6 flex items-center justify-center hover:bg-zinc-200"
            onClick={onClearSearchKey}
          >
            <Icon icon="lucide:x" className="w-4 h-4 text-muted-foreground" />
          </Button>
        )}
        <Button onClick={onSearch}>
          <Icon icon="lucide:search" className="w-4 h-4" />
        </Button>
      </div>
      <ScrollArea className="max-h-[calc(100vh-200px)]">
        <div className="relative min-h-[180px]">
          {search.loading && (
            <div className="absolute h-full w-full flex items-center justify-center">
              <div className="text-center">
                <Icon icon="lucide:loader" className="h-6 w-6 animate-spin mx-auto mb-2 text-muted-foreground" />
                <p className="text-xs text-muted-foreground">Loading...</p>
              </div>
            </div>
          )}
          {search.result.length > 0 &&
            search.result.map((item: any) => (
              <div
                key={item.id}
                className="relative px-6 py-4 mt-2 bg-card border border-border rounded-sm bg-secondary"
              >
                <div className="absolute right-10 top-1 text-xs text-white p-1 rounded-sm bg-primary-600">
                  score:{(item.distance * 100).toFixed(2) + "%"}
                </div>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="sm"
                        className="absolute right-2 top-1 h-6 w-6 flex items-center justify-center rounded-sm hover:bg-primary/80 hover:text-white transition-colors"
                        onClick={() => onCopy(item.metadata.content, item.id)}
                      />
                    }
                  >
                    <Icon icon={search.copyId === item.id ? "lucide:check" : "lucide:copy"} />
                  </TooltipTrigger>
                  <TooltipContent>{search.copyId === item.id ? "Copied" : "Copy"}</TooltipContent>
                </Tooltip>
                <div className="text-xs">{item.metadata.content}</div>
                <div className="border-t border-gray-300 pt-2 mt-2 text-xs text-muted-foreground">
                  Source: {item.metadata.from}
                </div>
              </div>
            ))}
          {search.result.length === 0 && !search.loading && (
            <div className="text-center text-muted-foreground py-12">
              <Icon icon="lucide:book-open-text" className="w-12 h-12 mx-auto mb-4 opacity-50" />
              <p className="text-sm mt-1">No data</p>
            </div>
          )}
        </div>
      </ScrollArea>
    </DialogContent>
  </Dialog>
);
