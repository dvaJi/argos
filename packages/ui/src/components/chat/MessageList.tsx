import { useEffect, useRef, useState } from "react";
import type { FC } from "react";
import { AnimatePresence, motion } from "motion/react";
import { MessageBlockAction } from "#/components/message/MessageBlockAction";
import { Arrive } from "#/components/motion/Arrive";
import { ENTER_TRANSITION } from "#/lib/motion";
import { useMessageCapture } from "#/composables/message/useMessageCapture";
import type { DisplayAssistantMessageBlock, DisplayMessage, MessageListItem } from "./messageListItems";
import MessageListRow from "./MessageListRow";
import LoadingState from "../primitives/LoadingState";

interface MessageListProps {
  messages: Array<MessageListItem>;
  conversationId?: string;
  ephemeralRateLimitBlock?: DisplayAssistantMessageBlock | null;
  ephemeralRateLimitMessageId?: string | null;
  isGenerating?: boolean;
  /** Status line text while generating (defaults to LoadingState's label). */
  statusLabel?: string;
  traceMessageIds?: Array<string>;
  isReadOnly?: boolean;
  /** The user message whose turn can be undone (the latest), if any. */
  undoMessageId?: string | null;
  onUndo?: (messageId: string) => void;
  onRetry: (messageId: string) => void;
  onDelete: (messageId: string) => void;
  onFork: (messageId: string) => void;
  onContinue: (conversationId: string, messageId: string) => void;
  onTrace: (messageId: string) => void;
  onEditSave: (payload: { messageId: string; text: string }) => void;
  onMeasure: (payload: { messageId: string; height: number }) => void;
}
const MessageList: FC<MessageListProps> = ({
  messages,
  conversationId = "",
  ephemeralRateLimitBlock = null,
  ephemeralRateLimitMessageId = null,
  isGenerating = false,
  statusLabel,
  traceMessageIds = [],
  isReadOnly = false,
  undoMessageId = null,
  onUndo,
  onRetry,
  onDelete,
  onFork,
  onContinue,
  onTrace,
  onEditSave,
  onMeasure,
}) => {
  const traceMessageIdSet = new Set(traceMessageIds);
  const liveMessageId = isGenerating ? findLiveAssistantId(messages) : null;
  const arrivals = useTailArrivals(conversationId, messages);
  const allRenderedMessages = messages;
  const displayMessages = allRenderedMessages;
  const displayMessagesRef = useRef(displayMessages);
  useEffect(() => {
    displayMessagesRef.current = displayMessages;
  });
  const { isCapturing, captureMessage } = useMessageCapture();
  const captureMessageRef = useRef(captureMessage);
  useEffect(() => {
    captureMessageRef.current = captureMessage;
  });
  const resolveCaptureParentId = (messageId: string, parentId?: string): string | undefined => {
    const messageItems = displayMessagesRef.current;
    if (parentId) {
      const parentMessage = messageItems.find((msg) => msg.id === parentId);
      if (parentMessage?.role === "user") {
        return parentId;
      }
    }
    const messageIndex = messageItems.findIndex((msg) => msg.id === messageId);
    if (messageIndex <= 0) {
      return undefined;
    }
    for (let index = messageIndex - 1; index >= 0; index -= 1) {
      const candidate = messageItems[index] as DisplayMessage;
      if (candidate.role === "user") {
        return candidate.id;
      }
    }
    return undefined;
  };
  const handleCopyImage = async (messageId: string, parentId: string | undefined, fromTop: boolean) => {
    const resolvedParentId = resolveCaptureParentId(messageId, parentId);
    await captureMessageRef.current({
      messageId,
      parentId: resolvedParentId,
      fromTop,
    });
  };
  return (
    <div data-testid="chat-message-list" className="chat-message-list w-full min-w-0 relative">
      <div className="relative mx-auto w-full max-w-5xl space-y-1 px-6 py-6">
        <div className="space-y-1">
          {allRenderedMessages.map((item) => (
            <Arrive key={item.id} animate={arrivals.has(item.id)}>
              <MessageListRow
                item={item}
                isGenerating={isGenerating}
                isLive={item.id === liveMessageId}
                showTrace={traceMessageIdSet.has(item.id)}
                isCapturing={isCapturing}
                isReadOnly={isReadOnly}
                canUndo={item.id === undoMessageId}
                onUndo={onUndo}
                onRetry={onRetry}
                onDelete={onDelete}
                onFork={onFork}
                onContinue={onContinue}
                onTrace={onTrace}
                onEditSave={onEditSave}
                onCopyImage={handleCopyImage}
                onMeasure={onMeasure}
              />
            </Arrive>
          ))}
        </div>

        {ephemeralRateLimitBlock && (
          <div data-rate-limit-indicator="true" className="pl-11 pr-11 pt-1">
            <MessageBlockAction
              messageId={ephemeralRateLimitMessageId || "__rate_limit__"}
              conversationId={conversationId}
              block={ephemeralRateLimitBlock}
              isReadOnly={isReadOnly}
            />
          </div>
        )}
        {/* In the flow, directly under the last message and lined up with its
            content, so it always sits at the bottom of the conversation. It
            grows/shrinks its own height on enter/exit so the scroll position
            never lurches. */}
        <AnimatePresence initial={false}>
          {isGenerating && (
            <motion.div
              key="status"
              data-testid="chat-status-line"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={ENTER_TRANSITION}
              className="pl-11"
            >
              <div className="pt-4">
                <LoadingState label={statusLabel} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};
export default MessageList;

/** The assistant message being streamed: the last one, if no user message follows it. */
function findLiveAssistantId(messages: Array<MessageListItem>): string | null {
  const last = messages.at(-1);
  return last?.role === "assistant" ? last.id : null;
}

/**
 * Ids of rows that just arrived at the end of the list (a sent message, the
 * reply starting) — those fade in. Rows from a thread switch, the initial
 * history load, or older history paged in at the top appear instantly, and a
 * streaming row that swaps its temporary id for the persisted one is not
 * treated as new.
 */
function useTailArrivals(conversationId: string, messages: Array<MessageListItem>): Set<string> {
  const ids = messages.map((message) => message.id);
  const [tracked, setTracked] = useState({ conversationId, ids, arrivals: new Set<string>() });
  const changed =
    tracked.conversationId !== conversationId ||
    tracked.ids.length !== ids.length ||
    tracked.ids.some((id, index) => id !== ids[index]);
  if (changed) {
    let arrivals = new Set<string>();
    const previousLast = tracked.ids.at(-1);
    if (tracked.conversationId === conversationId) {
      // An empty thread getting its first message counts as a tail arrival.
      const anchor = previousLast === undefined ? -1 : ids.lastIndexOf(previousLast);
      const tail = anchor >= 0 || previousLast === undefined ? ids.slice(anchor + 1) : [];
      // A burst of more than a couple of rows is a reload, not a live arrival.
      if (tail.length <= 2) {
        arrivals = new Set(tail);
      }
    }
    setTracked({ conversationId, ids, arrivals });
  }
  return tracked.arrivals;
}
