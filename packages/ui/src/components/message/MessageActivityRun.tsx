import { useState } from "react";
import type { FC } from "react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import type { DisplayAssistantMessageBlock } from "#/components/chat/messageListItems";
import { CountNoun, RollingNumber } from "#/components/motion/RollingNumber";
import { FAST_TRANSITION, SLOW_TRANSITION } from "#/lib/motion";
import { isReasoningBlock } from "./activityKinds";
import { buildBlockKey } from "./messageActivityGroups";
import { summarizeActivityRun } from "./activityRunSummary";
import type { SummarySegment } from "./activityRunSummary";
import { MessageBlockThink } from "./MessageBlockThink";
import MessageBlockToolCall from "./MessageBlockToolCall";

/* ─────────────────────────────────────────────────────────
 * ACTIVITY RUN — one quiet line for a burst of agent work
 *
 *   Ran 1 command · Read 6 files · Edited duration.ts
 *
 * The line is the same object from the first tool call to
 * the end of the turn; it only ever updates in place:
 *   - counts roll (RollingNumber), plurals grow their tail;
 *   - a new kind of work appends a phrase that fades in;
 *   - a phrase whose label changes ("Thinking" → "Thought
 *     for 4s") crossfades;
 *   - the phrase with work in flight shimmers, and what it
 *     is doing right now trails the line in mono.
 * Verbs are dim, objects are bright — the eye reads what was
 * touched. Clicking expands to the full per-call blocks.
 * ───────────────────────────────────────────────────────── */

const segmentLabelKey = (segment: SummarySegment): string =>
  `${segment.verb}|${segment.count ? `#${segment.count.one}` : (segment.object ?? "")}`;

const SegmentText: FC<{ segment: SummarySegment }> = ({ segment }) => {
  // Only the verb shimmers: background-clip text can't reach the animated
  // digits (they composite on their own layers), and the bright object
  // should stay readable while it counts up.
  const verbClass = segment.running ? "chat-shimmer" : segment.failed ? "text-destructive/80" : "text-muted-foreground";
  const objectClass = segment.failed ? "text-destructive" : "text-foreground/85";
  return (
    <span className="inline-flex items-baseline gap-[0.3em]">
      <span className={verbClass}>{segment.verb}</span>
      {segment.count ? (
        <span className={`inline-flex items-baseline gap-[0.3em] font-medium ${objectClass}`}>
          <RollingNumber value={segment.count.value} />
          <CountNoun value={segment.count.value} one={segment.count.one} many={segment.count.many} />
        </span>
      ) : segment.object ? (
        <span className={`font-medium ${objectClass}`}>{segment.object}</span>
      ) : null}
    </span>
  );
};

const RunBlock: FC<{ block: DisplayAssistantMessageBlock; messageId: string; threadId: string }> = ({
  block,
  messageId,
  threadId,
}) =>
  isReasoningBlock(block) ? (
    <MessageBlockThink block={block} />
  ) : (
    <MessageBlockToolCall block={block} messageId={messageId} threadId={threadId} />
  );

interface MessageActivityRunProps {
  blocks: Array<DisplayAssistantMessageBlock>;
  messageId: string;
  threadId: string;
  /** The turn is still streaming: enables layout tracking for in-place updates. */
  isLive?: boolean;
}

export const MessageActivityRun: FC<MessageActivityRunProps> = ({ blocks, messageId, threadId, isLive = false }) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const { segments, activeDetail } = summarizeActivityRun(blocks);
  if (segments.length === 0) {
    return null;
  }
  const label = segments
    .map((segment) =>
      [
        segment.verb,
        segment.count
          ? `${segment.count.value} ${segment.count.value === 1 ? segment.count.one : segment.count.many}`
          : segment.object,
      ]
        .filter(Boolean)
        .join(" "),
    )
    .join(", ");

  return (
    <div className="relative flex w-full min-w-0 flex-col" data-testid="activity-run">
      <button
        type="button"
        aria-expanded={isExpanded}
        aria-label={`${isExpanded ? "Hide" : "Show"} details: ${label}`}
        onClick={() => setIsExpanded((prev) => !prev)}
        className="group/run -mx-1 flex w-fit max-w-full min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-left text-[12.5px] leading-5 select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
      >
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-[0.45em]">
          <AnimatePresence initial={false}>
            {segments.map((segment, index) => (
              <m.span
                key={segment.key}
                layout={isLive ? "position" : false}
                initial={{ opacity: 0, x: -4, filter: "blur(2px)" }}
                animate={{ opacity: 1, x: 0, filter: "blur(0px)", transitionEnd: { filter: "none" } }}
                exit={{ opacity: 0, filter: "blur(2px)" }}
                transition={FAST_TRANSITION}
                className="relative inline-flex items-baseline gap-x-[0.45em] whitespace-nowrap"
              >
                {index > 0 && (
                  <span aria-hidden="true" className="text-muted-foreground/45">
                    ·
                  </span>
                )}
                <AnimatePresence mode="popLayout" initial={false}>
                  <m.span
                    key={segmentLabelKey(segment)}
                    initial={{ opacity: 0, filter: "blur(2px)" }}
                    animate={{ opacity: 1, filter: "blur(0px)", transitionEnd: { filter: "none" } }}
                    exit={{ opacity: 0, filter: "blur(2px)" }}
                    transition={FAST_TRANSITION}
                    className="inline-flex"
                  >
                    <SegmentText segment={segment} />
                  </m.span>
                </AnimatePresence>
              </m.span>
            ))}
          </AnimatePresence>
        </span>
        <AnimatePresence mode="popLayout" initial={false}>
          {activeDetail && (
            <m.span
              key={activeDetail}
              layout={isLive ? "position" : false}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={FAST_TRANSITION}
              className="min-w-0 truncate font-mono text-[11px] text-muted-foreground/70"
            >
              {activeDetail}
            </m.span>
          )}
        </AnimatePresence>
        <svg
          aria-hidden="true"
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`shrink-0 text-muted-foreground transition-[opacity,transform] duration-200 ${isExpanded ? "rotate-90 opacity-70" : "opacity-0 group-hover/run:opacity-70 group-focus-visible/run:opacity-70"}`}
        >
          <path d="M9 6l6 6-6 6" />
        </svg>
      </button>

      <AnimatePresence initial={false} mode="popLayout">
        {isExpanded && (
          <m.div
            key="details"
            layout="position"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={SLOW_TRANSITION}
            className="overflow-hidden"
          >
            <div
              className="mt-1 mb-1 ms-1 flex flex-col gap-0.5 border-s border-border ps-3"
              data-testid="activity-run-details"
            >
              {blocks.map((block, index) => (
                <RunBlock
                  key={buildBlockKey(block, messageId, index)}
                  block={block}
                  messageId={messageId}
                  threadId={threadId}
                />
              ))}
            </div>
          </m.div>
        )}
      </AnimatePresence>
    </div>
  );
};
