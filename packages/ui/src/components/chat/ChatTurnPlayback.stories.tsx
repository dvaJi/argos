import { useEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { TURN_END_MS, demoUserMessage, turnAt } from "#/storybook/chatTurnScript";
import type { MessageListItem } from "./messageListItems";
import MessageList from "./MessageList";

/* ─────────────────────────────────────────────────────────
 * CHAT TURN PLAYBACK — the chat's motion, end to end
 *
 * Plays a scripted agent turn through the real MessageList
 * on a clock: the user message arrives, text streams, reads
 * count up, a test runs, an edit lands, the answer streams,
 * the turn settles. Static stories freeze it at key moments.
 * `?playbackRate=0.25` in the story URL slows it down.
 * ───────────────────────────────────────────────────────── */

const noop = () => {};
const handlers = {
  onRetry: noop,
  onDelete: noop,
  onFork: noop,
  onContinue: noop,
  onTrace: noop,
  onEditSave: noop,
  onMeasure: noop,
};

/** History before the scripted turn, to check that settled rows stay still. */
const history = (count: number): Array<MessageListItem> =>
  Array.from({ length: count }, (_, index) => {
    const frame = turnAt(TURN_END_MS);
    const [user, assistant] = frame.messages;
    return [
      { ...user, id: `h-user-${index}`, orderSeq: index * 2 },
      { ...assistant, id: `h-assistant-${index}`, orderSeq: index * 2 + 1 },
    ];
  }).flat();

function Frame({ ms, priorTurns = 0 }: { ms: number; priorTurns?: number }) {
  const frame = turnAt(ms);
  return (
    <div className="max-w-4xl">
      <MessageList
        messages={[...history(priorTurns), ...frame.messages]}
        conversationId="thread-demo"
        isGenerating={frame.isGenerating}
        {...handlers}
      />
    </div>
  );
}

/** Replay remounts the whole run (clock + list) so it starts from scratch. */
function PlaybackView({ priorTurns = 0 }: { priorTurns?: number }) {
  const [run, setRun] = useState(0);
  return <PlaybackRun key={run} priorTurns={priorTurns} onReplay={() => setRun((value) => value + 1)} />;
}

function PlaybackRun({ priorTurns, onReplay }: { priorTurns: number; onReplay: () => void }) {
  const [ms, setMs] = useState(-400);
  useEffect(() => {
    const rate = Number(new URLSearchParams(window.location.search).get("playbackRate")) || 1;
    const startedAt = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const elapsed = (now - startedAt) * rate - 400;
      setMs(elapsed);
      if (elapsed < TURN_END_MS + 600) {
        frame = requestAnimationFrame(tick);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  // Before the user "sends", only history is on screen.
  const messages: Array<MessageListItem> = ms < 0 ? [] : ms < 250 ? [demoUserMessage()] : turnAt(ms).messages;
  return (
    <div className="max-w-4xl">
      <button
        type="button"
        className="mb-2 rounded border px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
        onClick={onReplay}
      >
        Replay
      </button>
      <MessageList
        messages={[...history(priorTurns), ...messages]}
        conversationId="thread-demo"
        isGenerating={ms >= 0 && ms < TURN_END_MS}
        {...handlers}
      />
    </div>
  );
}

export default {
  title: "Chat/TurnPlayback",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

type Story = StoryObj;

/** The whole turn, animated. Record this one. */
export const Playback: Story = { render: () => <PlaybackView /> };
/** Same turn under 40 settled turns: earlier turns must not move or re-group. */
export const PlaybackAfterHistory: Story = { render: () => <PlaybackView priorTurns={40} /> };
/** Reads counting up while text above has finished. */
export const MidReads: Story = { render: () => <Frame ms={1250} /> };
/** The test command in flight (shimmer + detail). */
export const CommandRunning: Story = { render: () => <Frame ms={2000} /> };
/** The final answer streaming. */
export const AnswerStreaming: Story = { render: () => <Frame ms={4300} /> };
/** Settled: the same layout as live, nothing reshuffled. */
export const Settled: Story = { render: () => <Frame ms={TURN_END_MS + 100} /> };
