import { isSessionBusy } from "#/stores/ui/sessionMapping";
import { useState, useRef } from "react";
import type { FC, HTMLAttributes, KeyboardEvent, RefObject } from "react";
import { Icon } from "@iconify/react";
import { Button } from "#shadcn/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "#shadcn/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#shadcn/components/ui/dialog";
import AgentTransferDialog from "#/components/agent/AgentTransferDialog";
import AgentSwitcher from "#/components/threads/AgentSwitcher";
import { MemoryManagerDialog } from "#settings/components/MemoryManagerDialog";
import { createConfigClient } from "#api/ConfigClient";
import { useAgentStore } from "#/stores/ui/agent";
import { useSessionStore, getNewConversationTargetAgentId } from "#/stores/ui/session";
import { useSidepanelStore } from "#/stores/ui/sidepanel";
import { useSidebarStore } from "#/stores/ui/sidebar";
import { useToast } from "#/components/use-toast";
interface ChatTopBarProps extends HTMLAttributes<HTMLDivElement> {
  sessionId: string;
  title: string;
  project: string;
  isReadOnly?: boolean;
}
const ChatTopBar: FC<ChatTopBarProps> = ({
  sessionId,
  title,
  project,
  isReadOnly: isReadOnlyProp = false,
  ...attrs
}) => {
  const sessionStore = useSessionStore();
  const agentStore = useAgentStore();
  const sidepanelStore = useSidepanelStore();
  const sidebarStore = useSidebarStore();
  const { toast } = useToast();
  const [isRenaming, setIsRenaming] = useState(false);
  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [moveDialogOpen, setMoveDialogOpen] = useState(false);
  const [moveDialogBusy, setMoveDialogBusy] = useState(false);
  const [moveDialogError, setMoveDialogError] = useState<string | null>(null);
  const [memoryDialogOpen, setMemoryDialogOpen] = useState(false);
  const [memoryCapabilities, setMemoryCapabilities] = useState<{
    memoryEnabled?: boolean;
    hasEmbeddingConfigured?: boolean;
  }>({});
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const newConversationTargetAgentId = getNewConversationTargetAgentId(agentStore, sessionStore);
  const showCollapsedNewChatButton = sidebarStore.collapsed && Boolean(newConversationTargetAgentId);
  const projectName = project.split("/").pop() ?? project;
  const currentSession = sessionStore.sessions.find((session) => session.id === sessionId) ?? null;
  const currentTitle = currentSession?.title ?? title;
  const showCollapsedNewChatSpacer = showCollapsedNewChatButton;
  const parentSessionId = currentSession?.parentSessionId ?? null;
  const isPinned = Boolean(currentSession?.isPinned);
  const isReadOnly = isReadOnlyProp === true;
  const currentAgent = agentStore.agents.find((agent) => agent.id === currentSession?.agentId) ?? null;
  const currentAgentName = currentAgent?.name ?? currentSession?.agentId ?? "";
  const transferAgents = toTransferAgents(agentStore.enabledAgents);
  const canMoveConversation =
    !isReadOnly && currentSession?.sessionKind === "regular" && !isSessionBusy(currentSession?.status);
  const canManageMemory = !isReadOnly && Boolean(currentSession?.agentId) && currentAgent?.type === "argos";
  const openMemoryDialog = async () => {
    const agentId = currentSession?.agentId;
    if (!agentId) {
      return;
    }
    setMemoryCapabilities({});
    try {
      const configClient = createConfigClient();
      const config = await configClient.resolveArgosAgentConfig(agentId);
      setMemoryCapabilities({
        memoryEnabled: config?.memoryEnabled,
        hasEmbeddingConfigured: Boolean(config?.memoryEmbedding?.providerId && config?.memoryEmbedding?.modelId),
      });
    } catch {
      setMemoryCapabilities({});
    }
    setMemoryDialogOpen(true);
  };
  const normalizedRenameValue = renameValue.trim();
  const canSubmitRename = normalizedRenameValue.length > 0 && normalizedRenameValue !== currentTitle.trim();
  const handleCollapsedNewChat = () => {
    void sessionStore.startNewConversation({
      refresh: true,
    });
  };
  const resetRenameState = () => {
    setRenameValue(currentTitle);
    setIsRenaming(false);
  };
  const openRenameDialog = async () => {
    if (isReadOnly) {
      return;
    }
    setRenameValue(currentTitle);
    setIsRenaming(true);
    requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
  };
  const handleRenameCancel = () => {
    resetRenameState();
  };
  const handleRenameConfirm = async () => {
    if (isReadOnly) {
      return;
    }
    const normalized = renameValue.trim();
    if (!normalized) {
      resetRenameState();
      return;
    }
    if (normalized === currentTitle.trim()) {
      resetRenameState();
      return;
    }
    try {
      await sessionStore.renameSession(sessionId, normalized);
      setIsRenaming(false);
    } catch (error) {
      console.error("Failed to rename chat:", error);
    }
  };
  const handleRenameInputKeydown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      void handleRenameConfirm();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      handleRenameCancel();
    }
  };

  // Reset the rename draft whenever the session switches (adjusted during render so
  // the React Compiler can track it), and when the session becomes read-only.
  const [renameSyncSessionId, setRenameSyncSessionId] = useState(sessionId);
  if (renameSyncSessionId !== sessionId) {
    setRenameSyncSessionId(sessionId);
    setRenameValue(currentTitle);
    setIsRenaming(false);
  }
  const [renameSyncReadOnly, setRenameSyncReadOnly] = useState(isReadOnlyProp);
  if (renameSyncReadOnly !== isReadOnlyProp) {
    setRenameSyncReadOnly(isReadOnlyProp);
    if (isReadOnlyProp) {
      setRenameValue(currentTitle);
      setIsRenaming(false);
    }
  }
  const handleClearConfirm = async () => {
    if (isReadOnly) {
      return;
    }
    try {
      await sessionStore.clearSessionMessages(sessionId);
    } catch (error) {
      console.error("Failed to clear messages:", error);
    }
    setClearDialogOpen(false);
  };
  const handleDeleteConfirm = async () => {
    if (isReadOnly) {
      return;
    }
    try {
      await sessionStore.deleteSession(sessionId);
    } catch (error) {
      console.error("Failed to delete chat:", error);
    }
    setDeleteDialogOpen(false);
  };
  const handleMoveConfirm = async (payload: { targetAgentId: string }) => {
    if (!canMoveConversation) {
      return;
    }
    setMoveDialogBusy(true);
    setMoveDialogError(null);
    try {
      await sessionStore.moveSessionToAgent(sessionId, payload.targetAgentId);
      setMoveDialogOpen(false);
    } catch (error) {
      setMoveDialogError(error instanceof Error ? error.message : String(error));
    }
    setMoveDialogBusy(false);
  };
  const handleExport = async (format: "markdown" | "html" | "txt" | "nowledge-mem") => {
    try {
      await sessionStore.exportSession(sessionId, format);
      const isNowledgeMem = format === "nowledge-mem";
      toast({
        title: isNowledgeMem ? "Nowledge Memory exported" : "Export successful",
        description: isNowledgeMem ? "Nowledge Memory file has been saved." : "Chat has been exported.",
        variant: "default",
      });
    } catch (error) {
      console.error("Export failed:", error);
      toast({
        title: "Export failed",
        description: "Could not export the chat.",
        variant: "destructive",
      });
    }
  };
  const handleBackToParent = async () => {
    if (!parentSessionId) {
      return;
    }
    try {
      await sessionStore.selectSession(parentSessionId);
    } catch (error) {
      console.error("Failed to navigate to parent session:", error);
    }
  };
  const openClearDialog = () => {
    if (isReadOnly) {
      return;
    }
    setClearDialogOpen(true);
  };
  const openDeleteDialog = () => {
    if (isReadOnly) {
      return;
    }
    setDeleteDialogOpen(true);
  };
  const openMoveDialog = async () => {
    if (!canMoveConversation) {
      return;
    }
    setMoveDialogError(null);
    if (agentStore.agents.length === 0) {
      await agentStore.fetchAgents();
    }
    setMoveDialogOpen(true);
  };
  const handleTogglePin = async () => {
    if (isReadOnly) {
      return;
    }
    try {
      await sessionStore.toggleSessionPinned(sessionId, !isPinned);
    } catch (error) {
      console.error("Failed to toggle pin status:", error);
    }
  };
  return (
    <>
      <div
        {...attrs}
        className={`sticky top-0 z-10 flex h-12 items-center justify-between bg-background/60 px-4 backdrop-blur-lg window-drag-region ${showCollapsedNewChatSpacer ? "pl-12" : ""}`}
      >
        <ChatTopBarLeft
          showCollapsedNewChatButton={showCollapsedNewChatButton}
          onCollapsedNewChat={handleCollapsedNewChat}
          parentSessionId={parentSessionId}
          onBackToParent={handleBackToParent}
          project={project}
          projectName={projectName}
          showAgentSwitcher={Boolean(currentAgent)}
          isReadOnly={isReadOnly}
          currentTitle={currentTitle}
          isRenaming={isRenaming}
          renameValue={renameValue}
          canSubmitRename={canSubmitRename}
          renameInputRef={renameInputRef}
          onRenameTrigger={openRenameDialog}
          onRenameValueChange={setRenameValue}
          onRenameCancel={handleRenameCancel}
          onRenameConfirm={() => void handleRenameConfirm()}
          onRenameKeydown={handleRenameInputKeydown}
        />

        <ChatTopBarActions
          canManageMemory={canManageMemory}
          onOpenMemory={() => void openMemoryDialog()}
          onToggleWorkspace={() => sidepanelStore.toggleWorkspace(sessionId)}
          onExport={handleExport}
          isReadOnly={isReadOnly}
          isPinned={isPinned}
          canMoveConversation={canMoveConversation}
          onTogglePin={() => void handleTogglePin()}
          onOpenMove={() => void openMoveDialog()}
          onOpenClear={openClearDialog}
          onOpenDelete={openDeleteDialog}
        />
      </div>

      <SessionConfirmDialog
        open={clearDialogOpen}
        title="Clear Messages"
        description="Are you sure you want to clear all messages in this conversation?"
        confirmLabel="Clear"
        onOpenChange={setClearDialogOpen}
        onConfirm={() => void handleClearConfirm()}
      />

      <SessionConfirmDialog
        open={deleteDialogOpen}
        title="Delete Chat"
        description="Are you sure you want to delete this conversation?"
        confirmLabel="Delete"
        onOpenChange={setDeleteDialogOpen}
        onConfirm={() => void handleDeleteConfirm()}
      />

      <AgentTransferDialog
        open={moveDialogOpen}
        onOpenChange={setMoveDialogOpen}
        mode="move-session"
        onConfirmDelete={handleDeleteConfirm}
        sourceAgentId={currentSession?.agentId ?? ""}
        sourceAgentName={currentAgentName}
        agents={transferAgents}
        sessionTitle={currentTitle}
        busy={moveDialogBusy}
        error={moveDialogError}
        onConfirmMove={handleMoveConfirm}
      />

      {canManageMemory && currentSession?.agentId && (
        <MemoryManagerDialog
          open={memoryDialogOpen}
          onOpenChange={setMemoryDialogOpen}
          agentId={currentSession.agentId}
          agentName={currentAgentName}
          memoryEnabled={memoryCapabilities.memoryEnabled}
          hasEmbeddingConfigured={memoryCapabilities.hasEmbeddingConfigured}
        />
      )}
    </>
  );
};
const toTransferAgents = <T extends { id: string; name: string; type: "argos" | "acp"; enabled: boolean }>(
  agents: Array<T>,
) =>
  agents.flatMap((agent) =>
    agent.type === "argos"
      ? [
          {
            id: agent.id,
            name: agent.name,
            type: agent.type,
            enabled: agent.enabled,
          },
        ]
      : [],
  );
interface ChatTopBarLeftProps {
  showCollapsedNewChatButton: boolean;
  onCollapsedNewChat: () => void;
  parentSessionId: string | null | undefined;
  onBackToParent: () => void;
  project: string;
  projectName: string;
  showAgentSwitcher: boolean;
  isReadOnly: boolean;
  currentTitle: string;
  isRenaming: boolean;
  renameValue: string;
  canSubmitRename: boolean;
  renameInputRef: RefObject<HTMLInputElement | null>;
  onRenameTrigger: () => void;
  onRenameValueChange: (value: string) => void;
  onRenameCancel: () => void;
  onRenameConfirm: () => void;
  onRenameKeydown: (event: KeyboardEvent) => void;
}

/** Left cluster: collapsed new-chat overlay, breadcrumbs, agent switcher, title. */
function ChatTopBarLeft(props: ChatTopBarLeftProps) {
  const {
    showCollapsedNewChatButton,
    onCollapsedNewChat,
    parentSessionId,
    onBackToParent,
    project,
    projectName,
    showAgentSwitcher,
    isReadOnly,
    currentTitle,
  } = props;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      {showCollapsedNewChatButton && (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-30 h-12">
          <Button
            variant="ghost"
            size="icon"
            data-testid="collapsed-new-chat-button"
            className="collapsed-new-chat-button pointer-events-auto absolute left-4 top-2.5 h-7 w-7 text-muted-foreground hover:text-foreground"
            title="New chat"
            aria-label="New chat"
            onClick={onCollapsedNewChat}
          >
            <Icon icon="lucide:plus" className="h-4 w-4" />
          </Button>
        </div>
      )}
      {parentSessionId && (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
          title="Back to parent"
          onClick={onBackToParent}
        >
          <Icon icon="lucide:corner-up-left" className="h-3.5 w-3.5" />
          <span>Back to parent</span>
        </Button>
      )}
      {project && (
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <Icon icon="lucide:folder" className="w-3.5 h-3.5 shrink-0" />
          <span className="text-xs truncate">{projectName}</span>
          <Icon icon="lucide:chevron-right" className="w-3 h-3 shrink-0" />
        </div>
      )}
      {showAgentSwitcher && <AgentSwitcher variant="topbar" className="text-muted-foreground" />}
      <ChatTopBarTitleSection
        isReadOnly={isReadOnly}
        currentTitle={currentTitle}
        isRenaming={props.isRenaming}
        renameValue={props.renameValue}
        canSubmitRename={props.canSubmitRename}
        renameInputRef={props.renameInputRef}
        onRenameTrigger={props.onRenameTrigger}
        onRenameValueChange={props.onRenameValueChange}
        onRenameCancel={props.onRenameCancel}
        onRenameConfirm={props.onRenameConfirm}
        onRenameKeydown={props.onRenameKeydown}
      />
    </div>
  );
}
interface ChatTopBarTitleSectionProps {
  isReadOnly: boolean;
  currentTitle: string;
  isRenaming: boolean;
  renameValue: string;
  canSubmitRename: boolean;
  renameInputRef: RefObject<HTMLInputElement | null>;
  onRenameTrigger: () => void;
  onRenameValueChange: (value: string) => void;
  onRenameCancel: () => void;
  onRenameConfirm: () => void;
  onRenameKeydown: (event: KeyboardEvent) => void;
}

/** Read-only title or the inline rename trigger/editor. */
function ChatTopBarTitleSection({
  isReadOnly,
  currentTitle,
  isRenaming,
  renameValue,
  canSubmitRename,
  renameInputRef,
  onRenameTrigger,
  onRenameValueChange,
  onRenameCancel,
  onRenameConfirm,
  onRenameKeydown,
}: ChatTopBarTitleSectionProps) {
  if (isReadOnly) {
    return (
      <div className="min-w-0 flex-1">
        <h2 className="text-sm font-medium truncate">{currentTitle}</h2>
      </div>
    );
  }
  return (
    <div className={`title-inline-shell no-drag min-w-0 flex-1 ${isRenaming ? "title-inline-shell--editing" : ""}`}>
      {!isRenaming ? (
        <button
          type="button"
          data-testid="chat-topbar-title-trigger"
          className="title-inline-trigger flex w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60"
          title="Rename"
          aria-label="Rename"
          onClick={onRenameTrigger}
        >
          <span className="truncate text-sm font-medium">{currentTitle}</span>
          <Icon icon="lucide:pencil" className="title-inline-icon h-3.5 w-3.5 shrink-0" />
        </button>
      ) : (
        <div className="title-inline-editor flex w-full min-w-0 items-center gap-1 rounded-md px-1 py-0.5">
          <input
            ref={renameInputRef}
            data-testid="chat-topbar-title-input"
            className="title-inline-input h-7 w-full min-w-0 flex-1 bg-transparent px-1 text-sm font-medium text-foreground outline-none"
            aria-label="Rename"
            value={renameValue}
            onChange={(e) => onRenameValueChange(e.target.value)}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={onRenameKeydown}
          />
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon"
              data-testid="chat-topbar-title-cancel"
              className="title-inline-action h-7 w-7 text-muted-foreground hover:text-foreground"
              title="Cancel"
              aria-label="Cancel"
              onClick={onRenameCancel}
            >
              <Icon icon="lucide:x" className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              data-testid="chat-topbar-title-save"
              className="title-inline-action h-7 w-7 text-primary hover:text-primary disabled:text-muted-foreground"
              title="Confirm"
              aria-label="Confirm"
              disabled={!canSubmitRename}
              onClick={onRenameConfirm}
            >
              <Icon icon="lucide:check" className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
interface ChatTopBarActionsProps {
  canManageMemory: boolean;
  onOpenMemory: () => void;
  onToggleWorkspace: () => void;
  onExport: (format: "markdown" | "html" | "txt" | "nowledge-mem") => void;
  isReadOnly: boolean;
  isPinned: boolean;
  canMoveConversation: boolean;
  onTogglePin: () => void;
  onOpenMove: () => void;
  onOpenClear: () => void;
  onOpenDelete: () => void;
}

/** Right cluster: memory, workspace, export menu, and the overflow menu. */
function ChatTopBarActions(props: ChatTopBarActionsProps) {
  const { canManageMemory, onOpenMemory, onToggleWorkspace, onExport, isReadOnly, isPinned, canMoveConversation } =
    props;
  return (
    <div className="flex items-center gap-1 no-drag">
      {canManageMemory && (
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground hover:text-foreground"
          title="Memory"
          aria-label="Memory"
          onClick={onOpenMemory}
        >
          <Icon icon="lucide:brain-circuit" className="w-4 h-4" />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7 text-muted-foreground hover:text-foreground"
        title="Workspace"
        onClick={onToggleWorkspace}
      >
        <Icon icon="lucide:folder-tree" className="w-4 h-4" />
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-muted-foreground hover:text-foreground"
              title="Share / Export"
            />
          }
        >
          <Icon icon="lucide:share" className="w-4 h-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem onClick={() => void onExport("markdown")}>
            <Icon icon="lucide:file-text" className="mr-2 h-4 w-4" />
            <span>Markdown Document (.md)</span>
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void onExport("html")}>
            <Icon icon="lucide:globe" className="mr-2 h-4 w-4" />
            <span>HTML Document (.html)</span>
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void onExport("txt")}>
            <Icon icon="lucide:file-type" className="mr-2 h-4 w-4" />
            <span>Plain Text (.txt)</span>
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void onExport("nowledge-mem")}>
            <Icon icon="lucide:brain" className="mr-2 h-4 w-4" />
            <span>Nowledge Memory (.json)</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {!isReadOnly && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-muted-foreground hover:text-foreground"
                title="More options"
              />
            }
          >
            <Icon icon="lucide:ellipsis" className="w-4 h-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem onClick={props.onTogglePin}>
              <Icon icon={isPinned ? "lucide:pin-off" : "lucide:pin"} className="mr-2 h-4 w-4" />
              <span>{isPinned ? "Unpin" : "Pin"}</span>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!canMoveConversation} onClick={props.onOpenMove}>
              <Icon icon="lucide:move-right" className="mr-2 h-4 w-4" />
              <span>Move conversation</span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={props.onOpenClear}>
              <Icon icon="lucide:eraser" className="mr-2 h-4 w-4" />
              <span>Clear messages</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive" onClick={props.onOpenDelete}>
              <Icon icon="lucide:trash-2" className="mr-2 h-4 w-4" />
              <span>Delete</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
interface SessionConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

/** Minimal destructive confirm dialog used for clear/delete. */
function SessionConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  onOpenChange,
  onConfirm,
}: SessionConfirmDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
export default ChatTopBar;
