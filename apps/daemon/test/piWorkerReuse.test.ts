import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { PiProviderExecutionPort } from "../src/host/pi-provider-execution";

// A turn runs on one Pi worker process. Changing config mid-turn (here: the
// codemode switch) changes the worker's signature, and getWorker() used to
// swap the worker right then: the outgoing worker's exit failed the running
// turn, and the steer that triggered the lookup went to a worker running no
// turn. A worker with a running turn is now kept until the turn settles.

/** Stand-in Pi worker: answers `init` with `ready`, logs every command it gets. */
const STAND_IN_WORKER = `
const fs = require("node:fs");
const log = (message) => fs.appendFileSync(process.env.PI_STAND_IN_LOG, process.pid + " " + message + "\\n");
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    log(message.type);
    if (message.type === "init") {
      process.stdout.write(JSON.stringify({ type: "ready", diagnostics: [] }) + "\\n");
    }
    if (message.type === "dispose") process.exit(0);
  }
});
process.stdin.on("end", () => process.exit(0));
`;

function createPort(options: { codemode: () => boolean }) {
  const sessionRepository = {
    get: vi.fn(async () => ({
      id: "session-1",
      agentId: "argos",
      providerId: "provider-1",
      modelId: "model-1",
      projectDir: "C:/workspace",
    })),
    getPlanMode: vi.fn(async () => false),
    getManualApproval: vi.fn(async () => false),
    getRestricted: vi.fn(async () => false),
    getDisabledAgentTools: vi.fn(async () => []),
    getGenerationSettings: vi.fn(async () => null),
    getPiSessionFile: vi.fn(() => undefined),
    getPermissionMode: vi.fn(async () => "default"),
  };
  const configPresenter = {
    getProviders: vi.fn(() => [
      {
        id: "provider-1",
        name: "Provider",
        apiType: "openai-completions",
        apiKey: "key",
        models: [{ id: "model-1", name: "Model", contextLength: 128000, maxTokens: 8192 }],
        customModels: [],
      },
    ]),
    resolveArgosAgentConfig: vi.fn(async () => ({ systemPrompt: "", defaultProjectPath: null })),
    getModelConfig: vi.fn(() => ({})),
    getSetting: vi.fn((key: string) => key === "pi_enable_codemode" && options.codemode()),
  };
  const profiles = {
    ensureProfile: vi.fn(() => "C:/agent"),
    readSettings: vi.fn(() => ({})),
    getSessionDir: vi.fn(() => "C:/sessions"),
  };
  return new PiProviderExecutionPort(
    configPresenter as never,
    sessionRepository as never,
    profiles as never,
    { publish: vi.fn(), subscribe: vi.fn() } as never,
    { listTools: vi.fn(async () => []), callTool: vi.fn(async () => ({ content: [] })) } as never,
    "C:/scratch",
  );
}

describe("Pi worker reuse", () => {
  let dir: string;
  let logFile: string;
  let port: PiProviderExecutionPort;
  let codemode: boolean;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "argos-pi-worker-"));
    const script = path.join(dir, "worker.js");
    fs.writeFileSync(script, STAND_IN_WORKER);
    logFile = path.join(dir, "commands.log");
    fs.writeFileSync(logFile, "");
    process.env.ARGOS_PI_WORKER_SCRIPT = script;
    process.env.PI_STAND_IN_LOG = logFile;
    codemode = false;
    port = createPort({ codemode: () => codemode });
  });

  afterEach(async () => {
    await port.dispose();
    delete process.env.ARGOS_PI_WORKER_SCRIPT;
    delete process.env.PI_STAND_IN_LOG;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** `<pid> <command>` per command every stand-in worker received. */
  const commands = () => fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean);

  it("keeps the worker of a running turn when the config changes, and applies the change once the turn settles", async () => {
    const internals = port as unknown as {
      getWorker(sessionId: string): Promise<{ process: { pid: number }; signature: string; turn?: unknown }>;
    };
    const first = await internals.getWorker("session-1");
    const firstPid = first.process.pid;

    // A turn starts on it, and the user switches codemode on in the meantime.
    first.turn = { commandId: "cmd-1" };
    codemode = true;
    const duringTurn = await internals.getWorker("session-1");
    expect(duringTurn).toBe(first);
    expect(commands().filter((entry) => entry.startsWith(`${firstPid} dispose`))).toEqual([]);

    // The turn settles: the next request gets a worker built with the new config.
    first.turn = undefined;
    const next = await internals.getWorker("session-1");
    expect(next).not.toBe(first);
    expect(next.signature).not.toBe(first.signature);
    expect(commands()).toContain(`${firstPid} dispose`);
  });

  it("still replaces an idle worker as soon as its config changes", async () => {
    const internals = port as unknown as {
      getWorker(sessionId: string): Promise<{ process: { pid: number }; signature: string }>;
    };
    const first = await internals.getWorker("session-1");
    codemode = true;
    const next = await internals.getWorker("session-1");

    expect(next).not.toBe(first);
    expect(next.signature).not.toBe(first.signature);
    expect(commands()).toContain(`${first.process.pid} dispose`);
  });
});
