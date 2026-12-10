import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessageRecord, SessionWithState } from "@argos/shared/types/agent-interface";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { recordLogLine, resetCapturedLogsForTests, setLogFileForTests } from "../src/diagnostics/logCapture";
import { configureTriage, prepareTriageSession } from "../src/diagnostics/triage";

describe("prepareTriageSession", () => {
  let dataDir = "";
  beforeEach(() => {
    resetCapturedLogsForTests();
    setLogFileForTests(null);
    dataDir = mkdtempSync(join(tmpdir(), "argos-triage-"));
    configureTriage({
      dataDir,
      configDir: join(dataDir, "config"),
      logsDir: join(dataDir, "logs"),
      databasePath: join(dataDir, "data", "argos.db"),
    });
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  it("writes the playbook, context and a redacted log copy", async () => {
    const now = new Date("2026-12-09T13:17:04.000Z");
    const failed = unsafeCoerce<ChatMessageRecord>({
      id: "m1",
      sessionId: "s1",
      role: "assistant",
      content: "[]",
      status: "error",
      metadata: JSON.stringify({
        error: { message: "POST /v1/generate → 500", details: "code: -32603", occurredAt: now.getTime() },
      }),
      createdAt: now.getTime() - 1000,
      updatedAt: now.getTime(),
    });
    recordLogLine("error", ["[acp] failed with key sk-proj-SECRETSECRETSECRET"]);

    const result = await prepareTriageSession(
      { messageId: "m1" },
      {
        get: async () =>
          unsafeCoerce<SessionWithState>({
            agentId: "command-code",
            providerId: "acp",
            modelId: "command-code",
            status: "error",
          }),
        getMessage: async () => failed,
        listMessages: async () => [failed],
      },
      now,
    );

    expect(result.dir).toBe(join(dataDir, "triage", "20261209-131704"));
    expect(result.seedMessage).toContain(`Read PLAYBOOK.md and CONTEXT.md in ${result.dir}`);
    expect(result.seedMessage).toContain("The error I saw: POST /v1/generate → 500");

    const context = await Bun.file(join(result.dir, "CONTEXT.md")).text();
    expect(context).toContain("- Agent: command-code");
    expect(context).toContain("code: -32603");
    expect(context).toContain("config.json (provider API keys)");
    expect(await Bun.file(join(result.dir, "PLAYBOOK.md")).text()).toContain("# Argos triage playbook");

    const log = await Bun.file(join(result.dir, "logs", "daemon.log")).text();
    expect(log).toContain("[acp] failed");
    expect(log).not.toContain("SECRET");
  });

  it("uses the user's description in the seed message", async () => {
    const result = await prepareTriageSession({ description: "Agents never answer" }, { get: async () => null });
    expect(result.seedMessage).toContain("What happened: Agents never answer");
    const context = await Bun.file(join(result.dir, "CONTEXT.md")).text();
    expect(context).toContain("without a specific failed message");
  });

  it("keeps only the newest triage folders", async () => {
    let last = "";
    for (let minute = 0; minute < 12; minute++) {
      const at = new Date(Date.UTC(2026, 11, 9, 13, minute, 0));
      last = (await prepareTriageSession({}, { get: async () => null }, at)).dir;
    }
    const { readdirSync } = await import("node:fs");
    const folders = readdirSync(join(dataDir, "triage")).sort();
    expect(folders).toHaveLength(10);
    expect(join(dataDir, "triage", folders.at(-1) ?? "")).toBe(last);
    expect(folders[0]).toBe("20261209-130200");
  });
});
