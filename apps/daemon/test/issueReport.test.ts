import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessageRecord, SessionWithState } from "@argos/shared/types/agent-interface";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { redactText } from "../src/diagnostics/redact";
import {
  flushCapturedLogs,
  getLogsInWindow,
  parseLogFileText,
  recordLogLine,
  resetCapturedLogsForTests,
  setLogFileForTests,
} from "../src/diagnostics/logCapture";
import { collectIssueReport } from "../src/diagnostics/issueReport";
import { describeErrorDetails, withErrorBlock } from "../src/diagnostics/errorDetails";

const opts = { homeDir: "/home/alice", machineName: "alice-box" };

describe("redactText", () => {
  it("drops provider keys, bearer tokens and secret-looking values", () => {
    const input = [
      "Authorization: Bearer abcdef0123456789xyz",
      "key sk-ant-api03-SECRETSECRETSECRET used",
      "ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      '{"apiKey":"SECRETVALUE","password": "hunter22"}',
      "token=SECRETVALUE&x=1",
    ].join("\n");
    const out = redactText(input, opts);
    expect(out).not.toContain("SECRET");
    expect(out).not.toContain("hunter22");
    expect(out).not.toContain("abcdef0123456789xyz");
    expect(out).toContain('"apiKey":"<redacted>"');
  });

  it("scrubs numeric, short, and pairing credentials", () => {
    const input =
      "password=123456 token=abc refresh_tokens=678900\nPairing code:  ABCD-EFGH\nARGOS1 P home.local private-pairing-value";
    const out = redactText(input, opts);
    expect(out).toBe(
      "password=<redacted> token=<redacted> refresh_tokens=<redacted>\nPairing code:  <redacted>\n<redacted>",
    );
  });

  it("keeps token counts", () => {
    expect(redactText("max_tokens: 4096 totalTokens=12", opts)).toBe("max_tokens: 4096 totalTokens=12");
  });

  it("strips query strings and private hosts from URLs but keeps public API hosts", () => {
    const out = redactText(
      "POST https://api.example.com/v1/generate?key=SECRET failed; ws://studio.tail1234.ts.net:3773/ws?token=SECRET.",
      opts,
    );
    expect(out).not.toContain("SECRET");
    expect(out).not.toContain("tail1234");
    expect(out).toContain("https://api.example.com/v1/generate");
    expect(out).toContain("ws://<host>/ws.");
  });

  it("replaces home paths, IPs and the machine name", () => {
    const out = redactText(
      "open /home/alice/projects/x and C:\\Users\\bob\\file on alice-box from 192.168.1.20 via 127.0.0.1",
      opts,
    );
    expect(out).toBe("open ~/projects/x and ~\\file on <hostname> from <ip> via 127.0.0.1");
  });
});

describe("describeErrorDetails", () => {
  it("includes JSON-RPC data, agent stderr and causes", () => {
    const cause = new Error("socket hang up");
    const error = Object.assign(new Error("Internal error", { cause }), {
      code: -32603,
      data: { status: 500, body: "Something unexpected happened." },
      acpStderr: "POST /v1/generate -> 500",
    });
    const details = describeErrorDetails(error);
    expect(details).toContain("code: -32603");
    expect(details).toContain('"status": 500');
    expect(details).toContain("agent stderr:\nPOST /v1/generate -> 500");
    expect(details).toContain("Caused by: Error: socket hang up");
  });
});

describe("collectIssueReport", () => {
  beforeEach(() => resetCapturedLogsForTests());

  const session = unsafeCoerce<SessionWithState>({
    id: "s1",
    agentId: "command-code",
    providerId: "acp",
    modelId: "command-code",
    status: "error",
  });

  const userMessage = unsafeCoerce<ChatMessageRecord>({
    id: "u1",
    sessionId: "s1",
    role: "user",
    content: JSON.stringify({ text: "update the docs in /home/alice/repo", files: [] }),
    status: "sent",
    metadata: "{}",
    createdAt: 1000,
    updatedAt: 1000,
  });

  it("anchors the error, prompt and log window on the failed message", async () => {
    const now = Date.now();
    const failed = unsafeCoerce<ChatMessageRecord>({
      id: "m1",
      sessionId: "s1",
      role: "assistant",
      content: JSON.stringify([{ type: "error", content: "POST /v1/generate -> 500", status: "error" }]),
      status: "error",
      metadata: JSON.stringify({
        provider: "acp",
        error: { message: "POST /v1/generate -> 500", details: "stack at /home/alice/x.ts", occurredAt: now },
      }),
      createdAt: now - 5000,
      updatedAt: now,
    });
    recordLogLine("error", ["[acp] turn failed key=sk-proj-SECRETSECRETSECRET"]);

    const report = await collectIssueReport(
      { messageId: "m1" },
      {
        get: async () => session,
        getMessage: async () => failed,
        listMessages: async () => [{ ...userMessage, createdAt: now - 6000 }, failed],
      },
    );

    expect(report.session?.agentId).toBe("command-code");
    expect(report.error?.message).toBe("POST /v1/generate -> 500");
    expect(report.error?.details).not.toContain("alice");
    expect(report.prompt).toContain("update the docs");
    expect(report.prompt).not.toContain("alice");
    expect(report.logs).toHaveLength(1);
    expect(report.logs[0]?.text).not.toContain("SECRET");
  });

  it("falls back to recent logs without a message", async () => {
    recordLogLine("info", ["hello"]);
    const report = await collectIssueReport({}, { get: async () => null });
    expect(report.error).toBeNull();
    expect(report.session).toBeNull();
    expect(report.logs.map((line) => line.text)).toEqual(["hello"]);
  });
});

describe("log file fallback", () => {
  let dir = "";
  beforeEach(() => {
    resetCapturedLogsForTests();
    dir = mkdtempSync(join(tmpdir(), "argos-logs-"));
  });
  afterEach(() => {
    setLogFileForTests(null);
    rmSync(dir, { recursive: true, force: true });
  });

  it("preserves persisted lines across successive flushes", async () => {
    const path = join(dir, "daemon.log");
    setLogFileForTests(path);
    recordLogLine("info", ["first"]);
    await flushCapturedLogs();
    recordLogLine("error", ["second"]);
    await flushCapturedLogs();
    expect(parseLogFileText(await Bun.file(path).text()).map((line) => line.text)).toEqual(["first", "second"]);
  });

  it("joins stack frames onto the entry above", () => {
    const entries = parseLogFileText(
      "2026-12-09T13:17:04.000Z ERROR boom\n    at a (x.ts:1:1)\n2026-12-09T13:17:05.000Z INFO next\n",
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]?.text).toBe("boom\n    at a (x.ts:1:1)");
    expect(entries[1]?.level).toBe("info");
  });

  it("reads lines the ring buffer no longer holds (e.g. after a restart)", async () => {
    const path = join(dir, "daemon.log");
    await Bun.write(`${path}.1`, "2026-12-09T13:16:00.000Z INFO older rotated line\n");
    await Bun.write(path, "2026-12-09T13:17:04.000Z ERROR [acp] turn failed\n");
    setLogFileForTests(path);
    const lines = await getLogsInWindow({
      since: Date.parse("2026-12-09T13:15:00.000Z"),
      until: Date.parse("2026-12-09T13:18:00.000Z"),
    });
    expect(lines.map((line) => line.text)).toEqual(["older rotated line", "[acp] turn failed"]);
  });
});

describe("withErrorBlock", () => {
  it("appends an error block after partial output, once", () => {
    const streamed = [{ type: "content", content: "Working on it" }];
    const blocks = withErrorBlock(streamed, "500");
    expect(blocks.map((block) => block.type)).toEqual(["content", "error"]);
    expect(withErrorBlock(blocks, "500")).toBe(blocks);
  });
});
