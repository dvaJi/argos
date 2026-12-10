import { useEffect, useRef } from "react";
import type { FC } from "react";
import MessageItemAssistant from "#/components/message/MessageItemAssistant";
import MessageItemUser from "#/components/message/MessageItemUser";
import { isCompactionMessageItem } from "./messageListItems";
import type { DisplayAssistantMessage, DisplayUserMessage, MessageListItem } from "./messageListItems";
interface MessageListRowProps {
  item: MessageListItem;
  isGenerating?: boolean;
  /** This row is the assistant message currently streaming. */
  isLive?: boolean;
  showTrace?: boolean;
  isCapturing?: boolean;
  isReadOnly?: boolean;
  /** Whether this (user) message is the latest turn that can be undone. */
  canUndo?: boolean;
  onUndo?: (messageId: string) => void;
  onRetry: (messageId: string) => void;
  onDelete: (messageId: string) => void;
  onFork: (messageId: string) => void;
  onContinue: (conversationId: string, messageId: string) => void;
  onTrace: (messageId: string) => void;
  onEditSave: (payload: { messageId: string; text: string }) => void;
  onCopyImage: (messageId: string, parentId: string | undefined, fromTop: boolean) => void;
  onMeasure: (payload: { messageId: string; height: number }) => void;
}
const MessageListRowBase: FC<MessageListRowProps> = ({
  item,
  isGenerating = false,
  isLive = false,
  showTrace = false,
  isCapturing = false,
  isReadOnly = false,
  canUndo = false,
  onUndo,
  onRetry,
  onDelete,
  onFork,
  onContinue,
  onTrace,
  onEditSave,
  onCopyImage,
  onMeasure,
}) => {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const measureFrameRef = useRef<number | null>(null);
  const lastMeasuredHeightRef = useRef(0);
  const hasBeenVisibleRef = useRef(typeof IntersectionObserver === "undefined");
  const emitMeasuredHeight = () => {
    if (!hasBeenVisibleRef.current) {
      return;
    }
    if (measureFrameRef.current !== null) {
      return;
    }
    measureFrameRef.current = window.requestAnimationFrame(() => {
      measureFrameRef.current = null;
      const messageId = item.id;
      if (!messageId) {
        return;
      }
      const height = rowRef.current?.offsetHeight ?? 0;
      if (height <= 0 || Math.abs(height - lastMeasuredHeightRef.current) < 1) {
        return;
      }
      lastMeasuredHeightRef.current = height;
      onMeasure({
        messageId,
        height,
      });
    });
  };
  useEffect(() => {
    const el = rowRef.current;
    if (!el) {
      return;
    }
    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) {
            return;
          }
          hasBeenVisibleRef.current = true;
          emitMeasuredHeight();
          io?.disconnect();
        },
        {
          rootMargin: "200px 0px",
        },
      );
      io.observe(el);
    } else {
      emitMeasuredHeight();
    }
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(emitMeasuredHeight);
      ro.observe(el);
    }
    return () => {
      io?.disconnect();
      ro?.disconnect();
      if (measureFrameRef.current !== null) {
        window.cancelAnimationFrame(measureFrameRef.current);
        measureFrameRef.current = null;
      }
    };
  }, [emitMeasuredHeight]);
  useEffect(() => {
    lastMeasuredHeightRef.current = 0;
    emitMeasuredHeight();
  }, [emitMeasuredHeight]);
  const getCompactionCopy = (status?: "compacting" | "compacted"): string =>
    status === "compacting" ? "Compacting..." : "Context compacted";
  return (
    <div ref={rowRef} className="message-list-row" data-message-id={item.id} data-message-role={item.role}>
      {isCompactionMessageItem(item) ? (
        <div
          data-compaction-indicator="true"
          data-compaction-status={item.compactionStatus ?? "compacted"}
          className="compaction-divider"
        >
          <div className="compaction-divider__line" />
          <span
            className={`compaction-divider__label ${item.compactionStatus === "compacting" ? "compaction-divider__label--compacting" : ""}`}
          >
            {getCompactionCopy(item.compactionStatus)}
          </span>
          <div className="compaction-divider__line" />
        </div>
      ) : item.role === "user" ? (
        <MessageItemUser
          message={item as DisplayUserMessage}
          isReadOnly={isReadOnly}
          onRetry={onRetry}
          onDelete={onDelete}
          onEditSave={onEditSave}
          onUndo={canUndo ? onUndo : undefined}
        />
      ) : item.role === "assistant" ? (
        <MessageItemAssistant
          message={item as DisplayAssistantMessage}
          useLegacyActions={false}
          isInGeneratingThread={isGenerating}
          isLive={isLive}
          showTrace={showTrace}
          isCapturingImage={isCapturing}
          isReadOnly={isReadOnly}
          onRetry={onRetry}
          onDelete={onDelete}
          onFork={onFork}
          onContinue={onContinue}
          onTrace={onTrace}
          onCopyImage={onCopyImage}
        />
      ) : null}
    </div>
  );
};
const MessageListRow = MessageListRowBase;
MessageListRow.displayName = "MessageListRow";
export default MessageListRow;
