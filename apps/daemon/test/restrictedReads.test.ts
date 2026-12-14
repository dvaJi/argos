import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { PiAgentProfileManager } from "../src/host/piAgentProfileManager";
import type { PiWorkerEvent, PiWorkerInit } from "../src/host/piWorkerProtocol";
import { restrictedReadBlock, skillReadRoots } from "../src/host/restrictedReads";

let base: string;
let project: string;
let secret: string;

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "argos-restricted-"));
  project = path.join(base, "project");
  secret = path.join(base, "hosts.yml");
  fs.mkdirSync(path.join(project, "src"), { recursive: true });
  // Shares the project's name as a prefix.
  fs.mkdirSync(path.join(base, "project-private"));
  fs.writeFileSync(path.join(project, "src", "a.ts"), "export {};\n");
  fs.writeFileSync(path.join(base, "project-private", "b.ts"), "private\n");
  fs.writeFileSync(secret, "oauth_token: SECRET-TOKEN\n");
});

afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const check = (tool: string, target?: unknown, roots: Array<string> = []) =>
  restrictedReadBlock(tool, target === undefined ? {} : { path: target }, project, roots);

describe("restrictedReadBlock", () => {
  it("allows the project folder in every form the tools accept", async () => {
    expect(await check("read", "src/a.ts")).toBeUndefined();
    expect(await check("read", "@src/a.ts")).toBeUndefined();
    expect(await check("read", path.join(project, "src", "a.ts"))).toBeUndefined();
    expect(await check("read", pathToFileURL(path.join(project, "src", "a.ts")).href)).toBeUndefined();
    expect(await check("grep")).toBeUndefined();
    expect(await check("find", "src")).toBeUndefined();
    expect(await check("ls", project)).toBeUndefined();
    // The tool itself reports a missing file.
    expect(await check("read", "src/missing.ts")).toBeUndefined();
  });

  it("refuses everything outside it", async () => {
    for (const target of [
      "../hosts.yml",
      "@../hosts.yml",
      "src/../../hosts.yml",
      secret,
      pathToFileURL(secret).href,
      "../project-private/b.ts",
      "../missing.txt",
      "~",
      "~/.config/gh/hosts.yml",
      "@~/.ssh/id_ed25519",
      "file://%",
      7,
    ]) {
      expect(await check("read", target), String(target)).toContain("inside its project folder");
    }
    for (const tool of ["grep", "find", "ls"]) {
      expect(await check(tool, ".."), tool).toContain("inside its project folder");
    }
  });

  it("refuses a link that leads out of the project", async () => {
    // A junction needs no special rights on Windows; other systems ignore the type.
    fs.symlinkSync(base, path.join(project, "link"), "junction");
    expect(await check("read", "link/hosts.yml")).toContain("inside its project folder");
    expect(await check("ls", "link")).toContain("inside its project folder");
  });

  it("accepts a project folder that is itself a link", async () => {
    const alias = path.join(base, "alias");
    fs.symlinkSync(project, alias, "junction");
    expect(await restrictedReadBlock("read", { path: "src/a.ts" }, alias, [])).toBeUndefined();
    expect(await restrictedReadBlock("read", { path: secret }, alias, [])).toContain("inside its project folder");
  });

  it("allows the agent's skills, but not the files next to a single-file skill", async () => {
    const skill = path.join(base, "skills", "triage");
    fs.mkdirSync(skill, { recursive: true });
    fs.writeFileSync(path.join(skill, "SKILL.md"), "skill");
    const note = path.join(base, "note.md");
    fs.writeFileSync(note, "skill");
    const roots = skillReadRoots([
      { filePath: path.join(skill, "SKILL.md"), baseDir: skill },
      { filePath: note, baseDir: base },
    ]);
    expect(await check("read", path.join(skill, "SKILL.md"), roots)).toBeUndefined();
    expect(await check("read", note, roots)).toBeUndefined();
    expect(await check("read", secret, roots)).toContain("inside its project folder");
  });

  it("still allows the project when a skill folder was removed", async () => {
    expect(await check("read", "src/a.ts", [path.join(base, "gone")])).toBeUndefined();
  });
});

describe("restricted Pi worker", () => {
  /** Runs one turn in which the model reads `targets`, and returns the tool results the model was sent. */
  async function readThroughWorker(restricted: boolean, targets: Array<string>): Promise<string> {
    const profiles = new PiAgentProfileManager(path.join(base, "data"));
    const agentDir = profiles.ensureProfile("test-agent");
    const requests: Array<string> = [];
    const model = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        requests.push(await request.text());
        const first = requests.length === 1;
        const toolCalls = targets.map((target, index) => ({
          index,
          id: `call_${index}`,
          type: "function",
          function: { name: "read", arguments: JSON.stringify({ path: target }) },
        }));
        const chunk = {
          id: "fixture",
          object: "chat.completion.chunk",
          model: "test-model",
          created: 1,
          choices: [
            {
              index: 0,
              delta: { role: "assistant", ...(first ? { tool_calls: toolCalls } : { content: "Done" }) },
              finish_reason: first ? "tool_calls" : "stop",
            },
          ],
        };
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      },
    });
    const child = spawn(process.execPath, [path.resolve(import.meta.dirname, "../src/host/piWorker.ts")], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
    const init: PiWorkerInit = {
      type: "init",
      sessionId: "session-1",
      cwd: project,
      agentDir,
      sessionDir: profiles.getSessionDir("test-agent"),
      provider: {
        id: "test-provider",
        name: "Test",
        api: "openai-completions",
        baseUrl: `http://127.0.0.1:${model.port}/v1`,
        apiKey: "test-key",
        model: {
          id: "test-model",
          name: "Test",
          reasoning: false,
          input: ["text"],
          contextWindow: 128_000,
          maxTokens: 8192,
        },
      },
      disabledTools: [],
      tools: [],
      orchestrationTools: [],
      projectTrusted: false,
      permissionMode: "default",
      restricted,
      allowedTools: ["read", "grep", "find", "ls"],
      profileFingerprint: "",
    };
    const settled = Promise.withResolvers<void>();
    child.once("exit", (code) => settled.reject(new Error(`Worker exited early: ${code}`)));
    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      const event = JSON.parse(line) as PiWorkerEvent;
      if (event.type === "ready") {
        send({ type: "prompt", id: "turn-1", text: "Read the files" });
      } else if (event.type === "settled") {
        settled.resolve();
      } else if (event.type === "error") {
        settled.reject(new Error(JSON.stringify(event)));
      }
    });
    send(init);
    try {
      await settled.promise;
      return requests.slice(1).join("\n");
    } finally {
      child.removeAllListeners("exit");
      child.kill();
      await model.stop(true);
    }
  }

  it("keeps a file outside the project from the model", async () => {
    const sent = await readThroughWorker(true, [secret, "src/a.ts"]);
    expect(sent).not.toContain("SECRET-TOKEN");
    expect(sent).toContain("inside its project folder");
    expect(sent).toContain("export {};");
  }, 20_000);

  it("leaves normal runs alone", async () => {
    expect(await readThroughWorker(false, [secret])).toContain("SECRET-TOKEN");
  }, 20_000);
});
