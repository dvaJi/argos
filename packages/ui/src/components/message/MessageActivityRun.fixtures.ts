import type { ComponentProps } from "react";
import { edge } from "#/storybook/edgeCases";
import { thoughtBlock, toolBlock } from "#/storybook/chatTurnScript";
import type { MessageActivityRun } from "./MessageActivityRun";

type Props = ComponentProps<typeof MessageActivityRun>;

const base = { messageId: "assistant-1", threadId: "thread-demo" };
const reads = (count: number, status: "success" | "loading" = "success") =>
  Array.from({ length: count }, (_, index) =>
    toolBlock(
      `read-${index}`,
      "read_file",
      { path: `src/module-${index}.ts` },
      index === count - 1 ? status : "success",
    ),
  );

export const messageActivityRunFixtures = {
  ideal: {
    ...base,
    blocks: [
      toolBlock(
        "c1",
        "bash",
        { command: "bun test src/duration.test.ts", timeout: 120_000 },
        "success",
        `bun test v1.3.4

src/duration.test.ts:
✓ parses single units [0.21ms]
✗ parses compound durations [0.34ms]
  error: invalid duration "1h30m"

 1 pass
 1 fail`,
      ),
      ...reads(6),
    ],
  },
  inFlight: {
    ...base,
    isLive: true,
    blocks: [...reads(3), toolBlock("c1", "bash", { command: "bun test src/duration.test.ts" }, "loading")],
  },
  thinking: {
    ...base,
    isLive: true,
    blocks: [thoughtBlock("r1", 0, "loading")],
  },
  singleEdit: {
    ...base,
    blocks: [
      toolBlock("e1", "edit_file", { path: "/home/dev/demo-bug/src/duration.ts" }),
      toolBlock("c1", "bash", { command: "bun test" }),
    ],
  },
  everyKind: {
    ...base,
    blocks: [
      thoughtBlock("r1", 4),
      toolBlock("s1", "grep", { pattern: "parseDuration" }),
      toolBlock("s2", "glob", { pattern: "src/**/*.ts" }),
      ...reads(2),
      toolBlock("e1", "edit_file", { path: "src/a.ts" }),
      toolBlock("e2", "create_file", { path: "src/b.ts" }),
      toolBlock("x1", "browser_navigate", {}),
    ],
  },
  failedCommand: {
    ...base,
    blocks: [
      ...reads(2),
      toolBlock("c1", "bash", { command: "bun test" }, "error", 'error: script "test" exited with code 1'),
    ],
  },
  deniedCall: {
    ...base,
    blocks: [...reads(1), toolBlock("c1", "bash", { command: "rm -rf build/" }, "denied", "User denied permission")],
  },
  longCommandInFlight: {
    ...base,
    isLive: true,
    blocks: [toolBlock("c1", "bash", { command: edge.longText(400) }, "loading")],
  },
  hugeCounts: {
    ...base,
    blocks: reads(1234),
  },
  windowsPath: {
    ...base,
    blocks: [
      toolBlock("e1", "edit_file", {
        path: String.raw`C:\Users\dev\project\src\components\Very Long Component Name.tsx`,
      }),
    ],
  },
  unicodeFile: {
    ...base,
    blocks: [toolBlock("e1", "edit_file", { path: `docs/${edge.emojiAndCjk}` })],
  },
} satisfies Record<string, Props>;
