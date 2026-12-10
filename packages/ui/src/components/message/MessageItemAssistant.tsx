import { useState, useEffect, useRef, useImperativeHandle, forwardRef } from "react";
import type { MouseEvent, ReactNode } from "react";
import type { DisplayAssistantMessage, DisplayAssistantMessageBlock } from "#/components/chat/messageListItems";
import { MessageBlockContent } from "./MessageBlockContent";
import { MessageBlockThink } from "./MessageBlockThink";
import MessageBlockToolCall from "./MessageBlockToolCall";
import { MessageBlockError } from "./MessageBlockError";
import { MessageBlockQuestionRequest } from "./MessageBlockQuestionRequest";
import { MessageToolbar } from "./MessageToolbar";
import { MessageInfo } from "./MessageInfo";
import { useUiSettingsStore } from "#/stores/uiSettingsStore";
import ModelIcon from "#/components/icons/ModelIcon";
import AgentAvatar from "#/components/icons/AgentAvatar";
import { agentStore } from "#/stores/ui/agent";
import { MessageBlockAction } from "./MessageBlockAction";
import { MessageBlockImage } from "./MessageBlockImage";
import { MessageBlockAudio } from "./MessageBlockAudio";
import { MessageBlockVideo } from "./MessageBlockVideo";
import { MessageBlockPlan } from "./MessageBlockPlan";
import { MessageActivityRun } from "./MessageActivityRun";
import { isReasoningBlock } from "./activityKinds";
import { Arrive } from "#/components/motion/Arrive";
import { MessageBlockFileChanges } from "./MessageBlockFileChanges";
import { buildAssistantRenderItems } from "./messageActivityGroups";
import type { AssistantRenderItem } from "./messageActivityGroups";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#shadcn/components/ui/dialog";
import { Button } from "#shadcn/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "#shadcn/components/ui/context-menu";
import { createDeviceClient } from "#api/DeviceClient";
import { useThemeStore } from "#/stores/theme";
const AUDIO_EXTENSIONS = [".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus"];
const VIDEO_EXTENSIONS = [".mp4", ".mov", ".m4v", ".webm", ".avi", ".mkv"];
const isAudioBlock = (block: DisplayAssistantMessageBlock): boolean => {
  if (block.type === "audio") {
    return true;
  }
  if (block.type !== "image") {
    return false;
  }
  const mimeType = block.image_data?.mimeType?.toLowerCase() || "";
  if (mimeType.startsWith("audio/")) {
    return true;
  }
  const data = block.image_data?.data || "";
  if (data.startsWith("data:audio/")) {
    return true;
  }
  if (data.startsWith("imgcache://") || data.startsWith("http://") || data.startsWith("https://")) {
    const lower = data.toLowerCase();
    return AUDIO_EXTENSIONS.some((ext) => lower.includes(ext));
  }
  return false;
};
const isInternalToolCall = (block: DisplayAssistantMessageBlock): boolean =>
  block.tool_call?.name === "update_plan" && block.extra?.internalTool === true;
const isVideoUrl = (value: string): boolean => {
  if (!value) {
    return false;
  }
  try {
    const normalizedUrl = value.startsWith("imgcache://")
      ? new URL(value.replace("imgcache://", "https://imgcache.local/"))
      : new URL(value);
    const pathname = normalizedUrl.pathname.toLowerCase();
    return VIDEO_EXTENSIONS.some((ext) => pathname.endsWith(ext));
  } catch {
    const lower = value.toLowerCase();
    return VIDEO_EXTENSIONS.some(
      (ext) => lower.endsWith(ext) || lower.includes(`${ext}?`) || lower.includes(`${ext}#`),
    );
  }
};
const getLegacyBlockData = (block: DisplayAssistantMessageBlock): string => {
  const content = block.content;
  if (content && typeof content === "object" && "data" in content) {
    return String(
      (
        content as {
          data?: unknown;
        }
      ).data ?? "",
    );
  }
  return typeof content === "string" ? content : "";
};
const isVideoBlock = (block: DisplayAssistantMessageBlock): boolean => {
  if (block.type === "video") {
    return true;
  }
  if (block.type !== "image") {
    return false;
  }
  const mimeType = block.image_data?.mimeType?.toLowerCase() || "";
  if (mimeType.startsWith("video/")) {
    return true;
  }
  const data = block.image_data?.data || getLegacyBlockData(block);
  if (data.startsWith("data:video/")) {
    return true;
  }
  if (data.startsWith("imgcache://") || data.startsWith("http://") || data.startsWith("https://")) {
    return isVideoUrl(data);
  }
  return false;
};
type HandleActionType =
  | "retry"
  | "delete"
  | "copy"
  | "prev"
  | "next"
  | "copyImage"
  | "copyImageFromTop"
  | "fork"
  | "trace";
interface MessageItemAssistantRef {
  handleAction: (action: HandleActionType) => void;
}
interface MessageItemAssistantProps {
  message: DisplayAssistantMessage;
  isCapturingImage: boolean;
  useLegacyActions?: boolean;
  isInGeneratingThread?: boolean;
  /** This is the message currently being streamed: new blocks animate in. */
  isLive?: boolean;
  showTrace?: boolean;
  isReadOnly?: boolean;
  onCopyImage?: (messageId: string, parentId: string | undefined, fromTop: boolean) => void;
  onVariantChanged?: (messageId: string) => void;
  onTrace?: (messageId: string) => void;
  onRetry?: (messageId: string) => void;
  onDelete?: (messageId: string) => void;
  onFork?: (messageId: string) => void;
  onContinue?: (conversationId: string, messageId: string) => void;
  onSwitchProvider?: () => void;
}
const MessageItemAssistant = forwardRef<MessageItemAssistantRef, MessageItemAssistantProps>((props, ref) => {
  const {
    message,
    isCapturingImage,
    useLegacyActions: useLegacyActionsProp,
    isInGeneratingThread: isInGeneratingThreadProp,
    isLive = false,
    showTrace: showTraceProp,
    isReadOnly: isReadOnlyProp,
    onContinue,
  } = props;
  const themeStore = useThemeStore();
  const deviceClient = createDeviceClient();
  const uiSettingsStore = useUiSettingsStore();
  const useLegacyActions = useLegacyActionsProp !== false;
  const resolvedIsInGeneratingThread = isInGeneratingThreadProp ?? false;
  const showTrace = showTraceProp ?? false;
  const isReadOnly = isReadOnlyProp === true;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [showSelectionMenu, setShowSelectionMenu] = useState(false);
  const [lastSelectionText, setLastSelectionText] = useState("");
  const [contextMenuPosition, setContextMenuPosition] = useState<{
    x?: number;
    y?: number;
  }>({});
  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(null);
  const [isForkDialogOpen, setIsForkDialogOpen] = useState(false);
  const currentThreadId = message.conversationId || "";
  const allVariants = (() => {
    const messageVariants = message.variants || [];
    const variantsById = new Map<string, DisplayAssistantMessage>();
    messageVariants.forEach((variant) => {
      if (variant.role === "assistant" && variant.is_variant !== 0) {
        variantsById.set(variant.id, variant);
      }
    });
    return Array.from(variantsById.values());
  })();
  const totalVariants = allVariants.length + 1;

  // Drop a selected variant id that no longer exists (derived instead of effect-pruned).
  const effectiveSelectedVariantId =
    selectedVariantId && allVariants.some((variant) => variant.id === selectedVariantId) ? selectedVariantId : null;
  const currentVariantIndex = (() => {
    if (!useLegacyActions) {
      return 0;
    }
    if (!effectiveSelectedVariantId) {
      return 0;
    }
    const variantIndex = allVariants.findIndex((v) => v.id === effectiveSelectedVariantId);
    return variantIndex !== -1 ? variantIndex + 1 : 0;
  })();
  const currentMessage = (() => {
    if (currentVariantIndex === 0) {
      return message;
    }
    return allVariants[currentVariantIndex - 1] || message;
  })();
  const currentContent = (() => {
    if (currentVariantIndex === 0) {
      return message.content as Array<DisplayAssistantMessageBlock>;
    }
    const variant = allVariants[currentVariantIndex - 1];
    return (variant?.content || message.content) as Array<DisplayAssistantMessageBlock>;
  })();
  // Only the streaming message is live. Every other message in the thread
  // stays settled (and grouped) while a new turn generates.
  const isSettled = !isLive && currentMessage.status !== "pending";
  const currentRenderItems = buildAssistantRenderItems({
    blocks: currentContent,
    messageId: currentMessage.id,
    messageUpdatedAt: currentMessage.updatedAt,
    isSettled,
    showContinueMarkers: uiSettingsStore.showContinueIndicator,
    isInternalToolCall,
  });
  const getSelectionInCurrentMessage = () => {
    const selection = window.getSelection();
    const root = rootRef.current;
    if (!selection || !root || selection.rangeCount === 0 || selection.isCollapsed) {
      return "";
    }
    const text = selection.toString().trim();
    if (!text) {
      return "";
    }
    const range = selection.getRangeAt(0);
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
      return "";
    }
    return text;
  };
  const resolveSelectionText = () => getSelectionInCurrentMessage() || lastSelectionText;
  const handleContextMenuOpen = (event: MouseEvent) => {
    if (useLegacyActions) {
      return;
    }
    setContextMenuPosition({
      x: event.clientX,
      y: event.clientY,
    });
    const text = getSelectionInCurrentMessage();
    setShowSelectionMenu(!!text);
    setLastSelectionText(text);
  };
  const handleSelectionCopy = () => {
    const text = resolveSelectionText();
    if (!text) {
      return;
    }
    deviceClient.copyText(text);
  };
  const handleSelectionTranslate = () => {
    const text = resolveSelectionText();
    if (!text) {
      return;
    }
    window.dispatchEvent(
      new CustomEvent("context-menu-translate-text", {
        detail: {
          text,
          x: contextMenuPosition.x,
          y: contextMenuPosition.y,
        },
      }),
    );
  };
  const handleSelectionAskAI = () => {
    if (isReadOnly) {
      return;
    }
    const text = resolveSelectionText();
    if (!text) {
      return;
    }
    window.dispatchEvent(
      new CustomEvent("context-menu-ask-ai", {
        detail: text,
      }),
    );
  };
  const handleBlockContinue = (conversationId: string, messageId: string) => {
    if (isReadOnly) {
      return;
    }
    onContinue?.(conversationId, messageId);
  };
  const handleAction = (action: HandleActionType) => {
    if (isReadOnly && (action === "retry" || action === "delete" || action === "fork")) {
      return;
    }
    if (action === "retry") {
      props.onRetry?.(currentMessage.id);
    } else if (action === "delete") {
      props.onDelete?.(currentMessage.id);
    } else if (action === "copy") {
      deviceClient.copyText(
        currentContent
          .flatMap((block) => {
            if (
              (block.type === "reasoning_content" || block.type === "artifact-thinking") &&
              !uiSettingsStore.copyWithCotEnabled
            ) {
              return [];
            }
            const trimmedContent = (block.content ?? "").trim();
            if (
              (block.type === "reasoning_content" || block.type === "artifact-thinking") &&
              uiSettingsStore.copyWithCotEnabled
            ) {
              return [`<think">\n${trimmedContent}\n</think">`];
            }
            return [trimmedContent];
          })
          .join("\n")
          .trim(),
      );
    } else if (action === "prev" || action === "next") {
      if (!useLegacyActions) {
        return;
      }
      let newIndex = currentVariantIndex;
      if (action === "prev" && newIndex > 0) {
        newIndex--;
      } else if (action === "next" && newIndex < totalVariants - 1) {
        newIndex++;
      }
      if (newIndex === currentVariantIndex) {
        return;
      }
      setSelectedVariantId(newIndex > 0 ? (allVariants[newIndex - 1]?.id ?? null) : null);
      props.onVariantChanged?.(message.id);
    } else if (action === "copyImage") {
      props.onCopyImage?.(message.id, currentMessage.parentId, false);
    } else if (action === "copyImageFromTop") {
      props.onCopyImage?.(message.id, currentMessage.parentId, true);
    } else if (action === "fork") {
      if (useLegacyActions) {
        setIsForkDialogOpen(true);
      } else {
        props.onFork?.(currentMessage.id);
      }
    } else if (action === "trace") {
      props.onTrace?.(currentMessage.id);
    }
  };
  const handleActionRef = useRef(handleAction);
  useEffect(() => {
    handleActionRef.current = handleAction;
  });
  const toolbarHandlers = {
    retry: () => handleActionRef.current("retry"),
    delete: () => handleActionRef.current("delete"),
    copy: () => handleActionRef.current("copy"),
    copyImage: () => handleActionRef.current("copyImage"),
    copyImageFromTop: () => handleActionRef.current("copyImageFromTop"),
    prev: () => handleActionRef.current("prev"),
    next: () => handleActionRef.current("next"),
    fork: () => handleActionRef.current("fork"),
    trace: () => handleActionRef.current("trace"),
  };
  useImperativeHandle(ref, () => ({
    handleAction,
  }));
  const content = (
    <div
      ref={rootRef}
      data-testid="chat-message-assistant"
      data-message-id={message.id}
      className="flex flex-row pl-4 pt-5 pr-11 group gap-2 w-full justify-start assistant-message-item"
      onContextMenu={handleContextMenuOpen}
    >
      <AssistantMessageAvatar
        modelProvider={currentMessage.model_provider}
        modelId={currentMessage.model_provider === "acp" ? currentMessage.model_id : undefined}
        isDark={themeStore.isDark}
      />

      <div className="flex flex-col w-full space-y-1.5">
        <MessageInfo name={currentMessage.model_name} timestamp={currentMessage.timestamp} />
        {/* An empty live reply shows nothing here: the chat's status line
            ("Working") already says the agent is on it. */}
        <AssistantMessageBlocks
          items={currentRenderItems}
          message={currentMessage}
          threadId={currentThreadId}
          isReadOnly={isReadOnly}
          isLive={!isSettled}
          hideReasoning={isSettled && uiSettingsStore.hideReasoningOnFinishedTurn}
          onContinue={handleBlockContinue}
        />
        <MessageToolbar
          loading={message.status === "pending"}
          usage={message.usage}
          isAssistant={true}
          currentVariantIndex={currentVariantIndex}
          totalVariants={totalVariants}
          isInGeneratingThread={resolvedIsInGeneratingThread}
          isCapturingImage={isCapturingImage}
          showTrace={showTrace}
          isReadOnly={isReadOnly}
          onRetry={toolbarHandlers.retry}
          onDelete={toolbarHandlers.delete}
          onCopy={toolbarHandlers.copy}
          onCopyImage={toolbarHandlers.copyImage}
          onCopyImageFromTop={toolbarHandlers.copyImageFromTop}
          onPrev={toolbarHandlers.prev}
          onNext={toolbarHandlers.next}
          onFork={toolbarHandlers.fork}
          onTrace={toolbarHandlers.trace}
        />
      </div>
    </div>
  );
  if (useLegacyActions) {
    return (
      <>
        {content}
        <ForkConversationDialog
          open={isForkDialogOpen}
          onOpenChange={setIsForkDialogOpen}
          onCancel={() => setIsForkDialogOpen(false)}
          onConfirm={() => {
            props.onFork?.(currentMessage.id);
            setIsForkDialogOpen(false);
          }}
        />
      </>
    );
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div />}>{content}</ContextMenuTrigger>
      <AssistantContextMenuItems
        showSelectionMenu={showSelectionMenu}
        isReadOnly={isReadOnly}
        disabledFork={message.status === "pending" || resolvedIsInGeneratingThread}
        onSelectionCopy={handleSelectionCopy}
        onSelectionTranslate={handleSelectionTranslate}
        onSelectionAskAI={handleSelectionAskAI}
        onAction={handleAction}
      />
    </ContextMenu>
  );
});
MessageItemAssistant.displayName = "MessageItemAssistant";
const AssistantMessageAvatar = ({
  modelProvider,
  modelId,
  isDark,
}: {
  modelProvider: string;
  modelId: string | undefined;
  isDark: boolean;
}) => (
  <div className="shrink-0 w-5 h-5 flex items-center justify-center">
    {modelProvider === "acp" ? (
      (() => {
        const agent = modelId ? agentStore.state.agents.find((a) => a.id === modelId) : undefined;
        return agent ? (
          <AgentAvatar agent={agent} className="w-4.5 h-4.5" />
        ) : (
          <ModelIcon modelId={modelId ?? ""} isDark={isDark} customClass="w-[18px] h-[18px]" />
        );
      })()
    ) : (
      <ModelIcon modelId={modelProvider} customClass="w-[18px] h-[18px]" isDark={isDark} />
    )}
  </div>
);

interface AssistantItemContext {
  message: DisplayAssistantMessage;
  threadId: string;
  isReadOnly: boolean;
  isLive: boolean;
  onContinue: (conversationId: string, messageId: string) => void;
}

const renderAssistantItem = (
  item: AssistantRenderItem,
  { message, threadId, isReadOnly, isLive, onContinue }: AssistantItemContext,
): ReactNode => {
  if (item.kind === "activity-run") {
    return <MessageActivityRun blocks={item.blocks} messageId={message.id} threadId={threadId} isLive={isLive} />;
  }
  const block = item.block;
  if (block.type === "content") {
    return <MessageBlockContent key={item.key} block={block} messageId={message.id} threadId={threadId} />;
  }
  if ((block.type === "reasoning_content" || block.type === "artifact-thinking") && block.content) {
    return <MessageBlockThink key={item.key} block={block} />;
  }
  if (block.type === "plan") {
    return <MessageBlockPlan key={item.key} block={block} />;
  }
  if (block.type === "tool_call" && !isInternalToolCall(block)) {
    return <MessageBlockToolCall key={item.key} block={block} messageId={message.id} threadId={threadId} />;
  }
  if (block.type === "action" && block.action_type === "question_request") {
    return <MessageBlockQuestionRequest key={item.key} block={block} />;
  }
  if (block.type === "action") {
    return (
      <MessageBlockAction
        key={item.key}
        messageId={message.id}
        conversationId={threadId}
        block={block}
        isReadOnly={isReadOnly}
        onContinue={onContinue}
      />
    );
  }
  if (isAudioBlock(block)) {
    return <MessageBlockAudio key={item.key} block={block} messageId={message.id} threadId={threadId} />;
  }
  if (isVideoBlock(block)) {
    return <MessageBlockVideo key={item.key} block={block} messageId={message.id} threadId={threadId} />;
  }
  if (block.type === "image") {
    return <MessageBlockImage key={item.key} block={block} messageId={message.id} threadId={threadId} />;
  }
  if (block.type === "file_changes") {
    return <MessageBlockFileChanges key={item.key} block={block} messageId={message.id} threadId={threadId} />;
  }
  if (block.type === "error") {
    return <MessageBlockError key={item.key} block={block} messageId={message.id} threadId={threadId} />;
  }
  return null;
};

/** Hides finished reasoning from settled runs when the user opted out of it. */
const withoutSettledReasoning = (item: AssistantRenderItem): AssistantRenderItem | null => {
  if (item.kind !== "activity-run") {
    return item;
  }
  const blocks = item.blocks.filter((block) => !isReasoningBlock(block));
  return blocks.length > 0 ? { ...item, blocks } : null;
};

const AssistantMessageBlocks = ({
  items,
  hideReasoning,
  ...context
}: AssistantItemContext & {
  items: Array<AssistantRenderItem>;
  hideReasoning: boolean;
}) => (
  <div className="flex flex-col w-full gap-1.5" data-message-content="true">
    {items.map((rawItem) => {
      const item = hideReasoning ? withoutSettledReasoning(rawItem) : rawItem;
      const node = item ? renderAssistantItem(item, context) : null;
      // While the turn is live, each new block fades up into place; history
      // renders instantly (Arrive reads `animate` only at mount).
      return node ? (
        <Arrive key={rawItem.key} animate={context.isLive}>
          {node}
        </Arrive>
      ) : null;
    })}
  </div>
);

const ForkConversationDialog = ({
  open,
  onOpenChange,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) => (
  <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Fork Conversation</DialogTitle>
        <DialogDescription>Create a new branch from this message?</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="default" onClick={onConfirm}>
          Confirm
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
);

const AssistantContextMenuItems = ({
  showSelectionMenu,
  isReadOnly,
  disabledFork,
  onSelectionCopy,
  onSelectionTranslate,
  onSelectionAskAI,
  onAction,
}: {
  showSelectionMenu: boolean;
  isReadOnly: boolean;
  disabledFork: boolean;
  onSelectionCopy: () => void;
  onSelectionTranslate: () => void;
  onSelectionAskAI: () => void;
  onAction: (action: HandleActionType) => void;
}) => (
  <ContextMenuContent className="w-56">
    {showSelectionMenu ? (
      <>
        <ContextMenuItem onClick={onSelectionCopy}>Copy</ContextMenuItem>
        <ContextMenuItem onClick={onSelectionTranslate}>Translate</ContextMenuItem>
        {!isReadOnly && <ContextMenuItem onClick={onSelectionAskAI}>Ask AI</ContextMenuItem>}
      </>
    ) : (
      <>
        <ContextMenuItem onClick={() => onAction("copy")}>Copy</ContextMenuItem>
        {!isReadOnly && <ContextMenuItem onClick={() => onAction("retry")}>Retry</ContextMenuItem>}
        {!isReadOnly && (
          <ContextMenuItem disabled={disabledFork} onClick={() => onAction("fork")}>
            Fork
          </ContextMenuItem>
        )}
        {!isReadOnly && <ContextMenuSeparator />}
        {!isReadOnly && <ContextMenuItem onClick={() => onAction("delete")}>Delete</ContextMenuItem>}
      </>
    )}
  </ContextMenuContent>
);

export default MessageItemAssistant;
