import type { ComponentProps } from "react";
import type { DisplayAssistantMessageBlock } from "#/components/chat/messageListItems";
import { edge } from "#/storybook/edgeCases";
import type MessageBlockToolCall from "./MessageBlockToolCall";

type Props = ComponentProps<typeof MessageBlockToolCall>;

const call = (
  name: string,
  params: Record<string, unknown> | string,
  {
    status = "success",
    response,
    ...rest
  }: {
    status?: DisplayAssistantMessageBlock["status"];
    response?: string;
    server_name?: string;
    imagePreviews?: NonNullable<DisplayAssistantMessageBlock["tool_call"]>["imagePreviews"];
    extra?: DisplayAssistantMessageBlock["extra"];
  } = {},
): DisplayAssistantMessageBlock => ({
  id: `call-${name}`,
  type: "tool_call",
  status,
  timestamp: 1_765_000_000_000,
  extra: rest.extra,
  tool_call: {
    id: `call-${name}`,
    name,
    params: typeof params === "string" ? params : JSON.stringify(params),
    response,
    server_name: rest.server_name,
    imagePreviews: rest.imagePreviews,
  },
});

const open = (block: DisplayAssistantMessageBlock): Props => ({
  block,
  messageId: "assistant-1",
  threadId: "thread-demo",
  defaultExpanded: true,
});

const TEST_OUTPUT = `bun test v1.3.4

src/duration.test.ts:
✓ parses single units [0.21ms]
✗ parses compound durations [0.34ms]
  error: invalid duration "1h30m"

 1 pass
 1 fail`;

const ANSI_OUTPUT =
  "\u001B[1mbun test\u001B[0m \u001B[2mv1.3.4\u001B[0m\n\u001B[32m✓\u001B[0m parses single units\n\u001B[31m✗\u001B[0m parses compound durations\n\n \u001B[32m1 pass\u001B[0m\n \u001B[31m1 fail\u001B[0m";

const STACK_TRACE = `TypeError: Cannot read properties of undefined (reading 'match')
    at parseDuration (/home/dev/demo-bug/src/duration.ts:12:21)
    at Object.<anonymous> (/home/dev/demo-bug/src/duration.test.ts:8:12)
    at Promise.then.completed (/home/dev/demo-bug/node_modules/jest-circus/build/utils.js:298:28)
    at new Promise (<anonymous>)
    at callAsyncCircusFn (/home/dev/demo-bug/node_modules/jest-circus/build/utils.js:231:10)`;

const FILE_CONTENT = Array.from(
  { length: 400 },
  (_, line) => `export const value${line} = parseDuration("${line % 24}h${line % 60}m"); // line ${line + 1}`,
).join("\n");

export const messageBlockToolCallFixtures = {
  ideal: open(call("bash", { command: "bun test src/duration.test.ts", timeout: 120_000 }, { response: TEST_OUTPUT })),
  collapsed: {
    ...open(call("read_file", { path: "src/duration.ts" }, { response: "export function parseDuration…" })),
    defaultExpanded: false,
  },
  running: open(call("bash", { command: "bun run build --watch" }, { status: "loading" })),
  hugeResponse: open(call("read_file", { path: "src/generated/values.ts" }, { response: FILE_CONTENT })),
  unbreakableResponse: open(call("fetch", { url: edge.longUrl }, { response: edge.unbreakable.repeat(20) })),
  hugeParams: open(call("write_file", { path: "src/generated/values.ts", content: FILE_CONTENT })),
  nestedParams: open(
    call(
      "browser_fill_form",
      {
        url: "https://example.com/signup",
        fields: [
          { selector: "#email", value: "dev@example.com" },
          { selector: "#plan", value: "team", options: { force: true, delayMs: 120 } },
        ],
        submit: true,
        retries: null,
      },
      { response: '{"ok":true,"submitted":true}' },
    ),
  ),
  nonJsonParams: open(call("raw_tool", "--flag value <not json>", { response: "done" })),
  noParamsNoResponse: open(call("list_sessions", "")),
  errorStackTrace: open(call("bash", { command: "bun test" }, { status: "error", response: STACK_TRACE })),
  errorWithoutResponse: open(call("bash", { command: "bun test" }, { status: "error" })),
  deniedPermission: open(
    call("bash", { command: "rm -rf build/" }, { status: "denied", response: "User denied permission" }),
  ),
  ansiEscapes: open(call("bash", { command: "bun test --color" }, { response: ANSI_OUTPUT })),
  diffEdit: open(
    call(
      "edit_text",
      { path: "src/duration.ts", old: String.raw`^(\d+)([hms])$`, new: String.raw`^(\d+[hms])+$` },
      {
        response: JSON.stringify({
          success: true,
          originalCode: String.raw`const RE = /^(\d+)([hms])$/;`,
          updatedCode: "const RE = /^(\\d+[hms])+$/;\nconst PART = /(\\d+)([hms])/g;",
          language: "typescript",
          replacements: 1,
        }),
      },
    ),
  ),
  mcpServerTool: open(
    call(
      "search_issues",
      { query: "is:open label:bug parseDuration" },
      { server_name: "github/mcp-server", response: "3 issues found" },
    ),
  ),
  imagePreviews: open(
    call(
      "take_screenshot",
      { url: "http://localhost:5173" },
      {
        response: "Captured 2 screenshots",
        imagePreviews: [
          { id: "shot-1", data: edge.sampleImageUrl, mimeType: "image/png", title: "Home", source: "screenshot" },
          { id: "shot-2", data: edge.brokenImageUrl, mimeType: "image/png", title: "Broken", source: "screenshot" },
        ],
      },
    ),
  ),
  subagentTasks: open(
    call(
      "subagent_orchestrator",
      { mode: "parallel" },
      {
        status: "loading",
        extra: {
          subagentProgress: JSON.stringify({
            runId: "run-1",
            mode: "parallel",
            tasks: [
              {
                taskId: "t1",
                displayName: "Reviewer",
                title: "Review the parser change",
                status: "running",
                sessionId: "s1",
              },
              { taskId: "t2", displayName: "Tester", title: edge.longText(160), status: "completed", sessionId: null },
            ],
          }),
        },
      },
    ),
  ),
  windowsPath: open(
    call(
      "read_file",
      { path: String.raw`C:\Users\dev\project\src\components\Very Long Component Name.tsx` },
      { response: "…" },
    ),
  ),
  longCommand: open(
    call(
      "bash",
      { command: `bun run scripts/migrate.ts ${"--table users --batch 500 ".repeat(12)}` },
      { response: "ok" },
    ),
  ),
  unicodeAndRtl: open(
    call("read_file", { path: `docs/${edge.emojiAndCjk}` }, { response: `${edge.rtl}\n${edge.emojiAndCjk}` }),
  ),
  multilineResponse: open(call("bash", { command: "git status" }, { response: edge.multiline })),
} satisfies Record<string, Props>;
