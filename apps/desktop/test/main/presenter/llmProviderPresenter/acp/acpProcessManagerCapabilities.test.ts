import { EventEmitter } from "events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createAcpTestPorts } from "./acpTestPorts";

const sdkMock = vi.hoisted(() => ({
  initializeResponse: {
    protocolVersion: 1,
    agentInfo: { name: "Agent One", version: "1.0.0" },
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: {
        image: true,
        audio: true,
        embeddedContext: true,
      },
      sessionCapabilities: {
        list: {},
        resume: {},
        close: {},
        fork: {},
      },
      mcpCapabilities: {
        http: true,
      },
    },
    authMethods: [{ id: "terminal", name: "Terminal", type: "terminal" }],
  },
  // Captured initialize/authenticate request payloads for wire assertions.
  requests: [] as Array<unknown>,
}));

vi.mock("@agentclientprotocol/sdk/unstable", () => {
  const connection = {
    closed: new Promise<void>(() => {}),
    agent: {
      request: vi.fn<(...args: any[]) => any>(async (...args: any[]) => {
        sdkMock.requests.push(args[1]);
        return sdkMock.initializeResponse;
      }),
      notify: vi.fn<(...args: any[]) => any>(async () => undefined),
    },
  };
  const app = {
    onRequest: vi.fn<(...args: any[]) => any>(() => app),
    onNotification: vi.fn<(...args: any[]) => any>(() => app),
    connect: vi.fn<(...args: any[]) => any>(() => connection),
  };
  return {
    PROTOCOL_VERSION: 1,
    methods: {
      agent: {
        initialize: "initialize",
        authenticate: "authenticate",
        session: {
          new: "session/new",
          load: "session/load",
          resume: "session/resume",
          close: "session/close",
          fork: "session/fork",
          setMode: "session/set_mode",
          setConfigOption: "session/set_config_option",
          prompt: "session/prompt",
          cancel: "session/cancel",
        },
      },
      client: {
        session: { requestPermission: "session/request_permission", update: "session/update" },
        elicitation: { create: "elicitation/create", complete: "elicitation/complete" },
        auth: { statusUpdate: "auth/status_update" },
        fs: { readTextFile: "fs/read_text_file", writeTextFile: "fs/write_text_file" },
        terminal: {
          create: "terminal/create",
          output: "terminal/output",
          release: "terminal/release",
          waitForExit: "terminal/wait_for_exit",
          kill: "terminal/kill",
        },
        mcp: { message: "mcp/message" },
      },
    },
    client: () => app,
    McpOverAcpProvider: class {
      handleRequest = vi.fn<(...args: any[]) => any>();
      registerServer = vi.fn<(...args: any[]) => any>();
    },
  };
});

vi.mock("electron", () => ({
  app: {
    getVersion: vi.fn<(...args: any[]) => any>(() => "0.0.0-test"),
    getPath: vi.fn<(...args: any[]) => any>(() => "/tmp"),
  },
}));

vi.mock("#/eventbus", () => ({
  eventBus: {
    sendToRenderer: vi.fn<(...args: any[]) => any>(),
  },
  SendTarget: {
    ALL_WINDOWS: "ALL_WINDOWS",
  },
}));

vi.mock("#/routes/publishArgosEvent", () => ({
  publishArgosEvent: vi.fn<(...args: any[]) => any>(),
}));

class MockChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin = new PassThrough();
  pid = 1234;
  killed = false;
  exitCode = null;
  signalCode = null;
  kill = vi.fn<(...args: any[]) => any>(() => true);
}

describe("AcpProcessManager initialized capabilities", () => {
  it("carries initialize capabilities into the ready process handle", async () => {
    const { AcpProcessManager } = await import("@argos/acp-runtime");
    const manager = new AcpProcessManager({
      providerId: "acp",
      ports: createAcpTestPorts(),
      resolveLaunchSpec: vi.fn<(...args: any[]) => any>(),
    });
    const child = new MockChild();
    vi.spyOn<(...args: any[]) => any>(manager as any, "spawnAgentProcess").mockResolvedValue(child);

    const handle = await (manager as any).spawnProcessOnce(
      {
        id: "agent-1",
        name: "Agent One",
        command: "agent",
      },
      "/tmp/workspace",
      {
        agentId: "agent-1",
        source: "manual",
        distributionType: "manual",
        command: "agent",
        args: [],
        env: {},
      },
      "manual:agent",
    );

    expect(handle.promptCapabilities).toEqual({
      image: true,
      audio: true,
      embeddedContext: true,
    });
    expect(handle.sessionCapabilities).toEqual({
      list: {},
      resume: {},
      close: {},
      fork: {},
    });
    expect(handle.supportsLoadSession).toBe(true);
    expect(handle.supportsSessionList).toBe(true);
    expect(handle.supportsSessionResume).toBe(true);
    expect(handle.supportsSessionClose).toBe(true);
    expect(handle.supportsSessionFork).toBe(true);
    expect(handle.authMethods).toEqual([{ id: "terminal", name: "Terminal", type: "terminal" }]);
    expect(handle.capabilitySnapshot?.supports).toEqual({
      loadSession: true,
      sessionList: true,
      sessionResume: true,
      sessionClose: true,
      sessionFork: true,
      sessionDelete: false,
      sessionArchive: false,
      sessionStatus: false,
      sessionTitle: false,
      authLogout: false,
    });
  });

  it("advertises clientCapabilities.auth.terminal on the initialize wire request", async () => {
    const { AcpProcessManager } = await import("@argos/acp-runtime");
    const manager = new AcpProcessManager({
      providerId: "acp",
      ports: createAcpTestPorts(),
      resolveLaunchSpec: vi.fn<(...args: any[]) => any>(),
    });
    const child = new MockChild();
    vi.spyOn<(...args: any[]) => any>(manager as any, "spawnAgentProcess").mockResolvedValue(child);

    const requestIndex = sdkMock.requests.length;
    await (manager as any).spawnProcessOnce(
      { id: "agent-1", name: "Agent One", command: "agent" },
      "/tmp/workspace",
      {
        agentId: "agent-1",
        source: "manual",
        distributionType: "manual",
        command: "agent",
        args: [],
        env: {},
      },
      "manual:agent",
    );

    // The client can present terminal auth (PTY + embedded terminal), so the
    // capability must be advertised unconditionally — agents gate their
    // authMethods on it. Regression: it used to be computed from the
    // initialize response (always undefined at that point), so it was never
    // advertised.
    const initRequest = sdkMock.requests[requestIndex] as { clientCapabilities?: { auth?: { terminal?: boolean } } };
    expect(initRequest.clientCapabilities?.auth).toEqual({ terminal: true });
  });

  it("omits auth.terminal when the host cannot present terminal flows", async () => {
    const { AcpProcessManager } = await import("@argos/acp-runtime");
    const manager = new AcpProcessManager({
      providerId: "acp",
      ports: createAcpTestPorts(),
      resolveLaunchSpec: vi.fn<(...args: any[]) => any>(),
      canPresentTerminalAuth: false,
    });
    const child = new MockChild();
    vi.spyOn<(...args: any[]) => any>(manager as any, "spawnAgentProcess").mockResolvedValue(child);

    const requestIndex = sdkMock.requests.length;
    await (manager as any).spawnProcessOnce(
      { id: "agent-1", name: "Agent One", command: "agent" },
      "/tmp/workspace",
      {
        agentId: "agent-1",
        source: "manual",
        distributionType: "manual",
        command: "agent",
        args: [],
        env: {},
      },
      "manual:agent",
    );

    const initRequest = sdkMock.requests[requestIndex] as { clientCapabilities?: { auth?: { terminal?: boolean } } };
    expect(initRequest.clientCapabilities?.auth).toBeUndefined();
  });
});
