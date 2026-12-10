import type {
  DisplayAssistantMessage,
  DisplayAssistantMessageBlock,
  DisplayUserMessage,
} from "#/components/chat/messageListItems";

/* ─────────────────────────────────────────────────────────
 * CHAT TURN SCRIPT — a deterministic agent turn over time
 *
 * `turnAt(ms)` returns the exact messages a live chat would
 * show `ms` milliseconds into a turn: text streaming in, a
 * burst of file reads, a test run, an edit, the final answer.
 * Static fixtures freeze it at chosen moments; the playback
 * story advances it on a clock so motion can be seen and
 * recorded. No Date.now(), no randomness.
 * ───────────────────────────────────────────────────────── */

const THREAD_ID = "thread-demo";
const BASE_TS = 1_765_000_000_000;

const usage = {
  context_usage: 0,
  tokens_per_second: 0,
  total_tokens: 0,
  generation_time: 0,
  first_token_time: 0,
  reasoning_start_time: 0,
  reasoning_end_time: 0,
  input_tokens: 0,
  output_tokens: 0,
};

const messageBase = {
  avatar: "",
  name: "Assistant",
  model_name: "Claude Opus",
  model_id: "claude-opus",
  model_provider: "anthropic",
  error: "",
  usage,
  conversationId: THREAD_ID,
  is_variant: 0,
};

export const demoUserMessage = (
  id = "user-1",
  text = "here's a failing test in ~/demo-bug - can you find and fix it?",
) =>
  ({
    ...messageBase,
    name: "You",
    id,
    role: "user",
    timestamp: BASE_TS,
    updatedAt: BASE_TS,
    status: "sent",
    orderSeq: 1,
    content: { files: [], links: [], think: false, search: false, text },
  }) satisfies DisplayUserMessage;

type Step =
  | { at: number; until: number; kind: "text"; id: string; text: string }
  | {
      at: number;
      until: number;
      kind: "tool";
      id: string;
      name: string;
      params: Record<string, unknown>;
      response?: string;
    }
  | { at: number; until: number; kind: "thought"; id: string; text: string };

const ANSWER = `Both tests pass now.

**The bug** (\`src/duration.ts\`): \`parseDuration\` matched the input against \`^(\\d+)([hms])$\`, which only allows one number+unit pair, so \`"1h30m"\` and \`"1h2m3s"\` fell into the \`invalid duration\` throw.

**The fix**: validate the whole string with \`^(\\d+[hms])+$\`, then sum every \`(\\d+)([hms])\` group. Single units (\`45s\`, \`2h\`) still work, and anything else — trailing junk like \`1hx30m\`, or empty input — is still rejected with the same error.`;

const READS = ["package.json", "src/duration.ts", "src/duration.test.ts", "src/index.ts", "tsconfig.json", "README.md"];

const STEPS: Array<Step> = [
  { at: 450, until: 700, kind: "text", id: "t1", text: "I'll take a look at the project." },
  ...READS.map((path, index): Step => ({
    at: 800 + index * 160,
    until: 800 + index * 160 + 140,
    kind: "tool",
    id: `read-${index}`,
    name: "read_file",
    params: { path },
    response: `// ${path}`,
  })),
  {
    at: 1800,
    until: 2250,
    kind: "tool",
    id: "test-1",
    name: "bash",
    params: { command: "bun test src/duration.test.ts" },
    response: '2 fail\n  ✗ parses compound durations\n    error: invalid duration "1h30m"',
  },
  {
    at: 2350,
    until: 2800,
    kind: "text",
    id: "t2",
    text: "The parser only accepts a single `number+unit` pair, but the tests expect compound forms like `1h30m`. Fixing it:",
  },
  {
    at: 2900,
    until: 3150,
    kind: "tool",
    id: "edit-1",
    name: "edit_file",
    params: { path: "src/duration.ts" },
    response: "Applied 1 edit",
  },
  {
    at: 3200,
    until: 3650,
    kind: "tool",
    id: "test-2",
    name: "bash",
    params: { command: "bun test src/duration.test.ts" },
    response: "2 pass",
  },
  { at: 3750, until: 5300, kind: "text", id: "t3", text: ANSWER },
];

/** When the turn ends: the agent goes idle and the message settles. */
export const TURN_END_MS = 5500;

const blockFor = (step: Step, ms: number): DisplayAssistantMessageBlock => {
  const done = ms >= step.until;
  const timestamp = BASE_TS + step.at;
  if (step.kind === "text") {
    const progress = Math.min(1, (ms - step.at) / Math.max(1, step.until - step.at));
    // Stream at word boundaries, like token chunks.
    const cut = step.text.slice(0, Math.ceil(step.text.length * progress));
    const content = done ? step.text : cut.slice(0, Math.max(cut.lastIndexOf(" "), 1));
    return { id: step.id, type: "content", content, status: done ? "success" : "loading", timestamp };
  }
  if (step.kind === "thought") {
    return {
      id: step.id,
      type: "reasoning_content",
      content: step.text,
      status: done ? "success" : "loading",
      timestamp,
      reasoning_time: { start: timestamp, end: BASE_TS + (done ? step.until : ms) },
    };
  }
  return {
    id: step.id,
    type: "tool_call",
    status: done ? "success" : "loading",
    timestamp,
    tool_call: {
      id: step.id,
      name: step.name,
      params: JSON.stringify(step.params),
      response: done ? step.response : undefined,
    },
  };
};

export interface TurnFrame {
  messages: [DisplayUserMessage, DisplayAssistantMessage];
  isGenerating: boolean;
}

/** The chat exactly `ms` milliseconds into the scripted turn. */
export const turnAt = (ms: number): TurnFrame => {
  const isGenerating = ms < TURN_END_MS;
  const content = STEPS.flatMap((step) => (ms >= step.at ? [blockFor(step, ms)] : []));
  return {
    isGenerating,
    messages: [
      demoUserMessage(),
      {
        ...messageBase,
        id: "assistant-1",
        role: "assistant",
        timestamp: BASE_TS + 300,
        updatedAt: BASE_TS + Math.min(ms, TURN_END_MS),
        status: isGenerating ? "pending" : "sent",
        orderSeq: 2,
        content,
      },
    ],
  };
};

/** Just the activity blocks of a run, for MessageActivityRun fixtures. */
export const toolBlock = (
  id: string,
  name: string,
  params: Record<string, unknown>,
  status: DisplayAssistantMessageBlock["status"] = "success",
  response: string | undefined = status === "success" ? "ok" : undefined,
): DisplayAssistantMessageBlock => ({
  id,
  type: "tool_call",
  status,
  timestamp: BASE_TS,
  tool_call: { id, name, params: JSON.stringify(params), response },
});

export const thoughtBlock = (
  id: string,
  seconds: number,
  status: DisplayAssistantMessageBlock["status"] = "success",
): DisplayAssistantMessageBlock => ({
  id,
  type: "reasoning_content",
  content: "The parser regex anchors a single pair; compound input never matches.",
  status,
  timestamp: BASE_TS,
  reasoning_time: { start: BASE_TS, end: BASE_TS + seconds * 1000 },
});
