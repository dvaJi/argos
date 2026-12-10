import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { afterEach, describe, expect, it } from "bun:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { PiWorkerEvent, PiWorkerInit } from "../src/host/piWorkerProtocol";
import { PiAgentProfileManager } from "../src/host/piAgentProfileManager";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("Pi worker", () => {
  it("discovers bridged tools in Codemode and counts only new usage after resuming", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "argos-pi-worker-"));
    directories.push(dataDir);
    const profiles = new PiAgentProfileManager(dataDir);
    const agentDir = profiles.ensureProfile("test-agent");
    const sessionDir = profiles.getSessionDir("test-agent");
    const history = SessionManager.create(dataDir, sessionDir);
    history.appendMessage({ role: "user", content: "Previous turn", timestamp: Date.now() });
    const previousUsage = {
      input: 100,
      output: 25,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 125,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    history.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "Previous reply" }],
      api: "openai-completions",
      provider: "test-provider",
      model: "test-model",
      usage: previousUsage,
      stopReason: "stop",
      timestamp: Date.now(),
    });
    history.appendUsage("subagent", "test-provider", "test-model", previousUsage);
    await Bun.write(
      path.join(agentDir, "extensions", "fixture-usage.ts"),
      `export default (pi) => {
        pi.on("agent_start", () => {
          pi.appendUsage({
            kind: "delegated-fixture",
            provider: "test-provider",
            model: "test-model",
            usage: { input: 3, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 5,
                     cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
          });
        });
      };`,
    );
    const script = [
      'if (!(await api("fixture")).includes("sample")) throw new Error("missing MCP signature");',
      'if (!(await api("orchestration")).includes("sample_orchestration")) throw new Error("missing orchestration signature");',
      "return await tools.sample({});",
    ].join("\n");
    let modelCalls = 0;
    const model = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        const callTool = modelCalls++ === 0;
        const delta = callTool
          ? {
              tool_calls: [
                {
                  index: 0,
                  id: "call_fixture",
                  type: "function",
                  function: { name: "codemode", arguments: JSON.stringify({ code: script }) },
                },
              ],
            }
          : { content: "Done" };
        const chunk = {
          id: "fixture",
          object: "chat.completion.chunk",
          model: "test-model",
          created: 1,
          choices: [
            { index: 0, delta: { role: "assistant", ...delta }, finish_reason: callTool ? "tool_calls" : "stop" },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        };
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      },
    });
    const workerPath = path.resolve(import.meta.dirname, "../src/host/piWorker.ts");
    const child = spawn(process.execPath, [workerPath], { stdio: ["pipe", "pipe", "pipe"] });
    const errors: string[] = [];
    const toolRequests: Array<string> = [];
    let usage: Extract<PiWorkerEvent, { type: "usage" }>["usage"] | undefined;
    const settled = Promise.withResolvers<void>();
    let turnTimeout: ReturnType<typeof setTimeout> | undefined;
    child.stderr.on("data", (chunk) => errors.push(String(chunk)));

    const ready = new Promise<Extract<PiWorkerEvent, { type: "ready" }>>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`Worker timed out: ${errors.join("")}`)), 10_000);
      readline.createInterface({ input: child.stdout }).on("line", (line) => {
        let event: PiWorkerEvent;
        try {
          event = JSON.parse(line) as PiWorkerEvent;
        } catch {
          errors.push(`Unexpected worker stdout: ${line}\n`);
          return;
        }
        if (event.type === "toolEnd" || event.type === "diagnostic") errors.push(line);
        if (event.type === "mcpRequest") {
          toolRequests.push(event.toolName);
          child.stdin.write(
            `${JSON.stringify({ type: "mcpResponse", id: event.id, response: { toolCallId: event.toolCallId, content: "sample result" } })}\n`,
          );
        } else if (event.type === "permissionRequest") {
          child.stdin.write(`${JSON.stringify({ type: "permissionResponse", id: event.id, granted: true })}\n`);
        } else if (event.type === "usage") {
          usage = event.usage;
        } else if (event.type === "settled" && event.id === "turn-one") {
          settled.resolve();
        }
        if (event.type === "ready") {
          clearTimeout(timeout);
          resolve(event);
        }
        if (event.type === "error" && typeof event.message === "string") {
          clearTimeout(timeout);
          errors.push(`Worker error event: ${line}\n`);
          reject(new Error(`Pi worker reported an error during initialization: ${line}`));
        } else if (event.type === "error") {
          errors.push(`Malformed worker error event: ${line}\n`);
        }
      });
    });

    const command: PiWorkerInit = {
      type: "init",
      sessionId: "session-one",
      cwd: dataDir,
      agentDir,
      sessionDir,
      sessionFile: history.getSessionFile(),
      provider: {
        id: "test-provider",
        name: "Test Provider",
        api: "openai",
        apiKey: "test-key",
        baseUrl: new URL("/v1", model.url).href,
        model: {
          id: "test-model",
          name: "Test Model",
          reasoning: false,
          input: ["text"],
          contextWindow: 8_192,
          maxTokens: 1_024,
          samplingParams: { temperature: 0.3, top_p: 0.9 },
        },
      },
      disabledTools: [],
      codemode: { providers: [] },
      tools: [
        {
          type: "function",
          function: { name: "sample", description: "Fixture tool", parameters: { type: "object", properties: {} } },
          server: { name: "fixture", icons: "", description: "Fixture MCP" },
        },
      ],
      orchestrationTools: [
        {
          type: "function",
          source: "agent",
          function: {
            name: "sample_orchestration",
            description: "Fixture orchestration tool",
            parameters: { type: "object", properties: {} },
          },
          server: { name: "argos-orchestration", icons: "", description: "Fixture orchestration" },
        },
      ],
      projectTrusted: false,
      permissionMode: "default",
      profileFingerprint: "test",
    };
    child.stdin.write(`${JSON.stringify(command)}\n`);

    try {
      const event = await ready;
      expect(event.sessionFile).toContain(".jsonl");
      expect(path.dirname(event.sessionFile!)).toBe(sessionDir);
      turnTimeout = setTimeout(() => settled.reject(new Error(`Worker turn timed out: ${errors.join("")}`)), 8_000);
      child.stdin.write(`${JSON.stringify({ type: "prompt", id: "turn-one", text: "Run the fixture lookup" })}\n`);
      await settled.promise;
      expect(toolRequests, errors.join("\n")).toEqual(["sample"]);
      expect(usage).toMatchObject({ input: 23, output: 12, total: 35 });
    } finally {
      child.stdin.write(`${JSON.stringify({ type: "dispose" })}\n`);
      clearTimeout(turnTimeout);
      child.kill();
      await model.stop(true);
    }
  }, 20_000);
});
