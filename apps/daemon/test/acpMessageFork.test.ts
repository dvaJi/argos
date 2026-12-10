import { describe, it, expect, vi } from "bun:test";
import { methods as acpMethods } from "@agentclientprotocol/sdk/unstable";
import { AcpProviderExecutionPort } from "../src/host/acp-provider-execution";

const createPort = (options: { bound?: boolean; forkFails?: boolean } = {}) => {
  const { bound = true, forkFails = false } = options;
  const sessionRepository = {
    get: vi.fn(async (id: string) => ({ id, title: "Source", modelId: "agent-1", projectDir: "/work" })),
    forkSession: vi.fn(async (_source: string, _target: string, title?: string) => ({
      id: "fork-1",
      title: title ?? "Fork of Source",
    })),
  };
  const request = vi.fn(async (method: string) => {
    if (method === acpMethods.agent.session.fork) {
      if (forkFails) {
        throw new Error("fork rejected");
      }
      return { sessionId: "acp-forked" };
    }
    return {};
  });
  const saveSessionData = vi.fn(async () => {});
  const runtime = {
    processManager: { getBoundProcess: () => (bound ? { connection: { agent: { request } } } : undefined) },
    sessionPersistence: {
      getSessionData: async () => ({ sessionId: "acp-source" }),
      getWorkdir: async () => "/work",
      saveSessionData,
    },
  };
  const port = new AcpProviderExecutionPort({} as never, sessionRepository as never, { publish: vi.fn() } as never, {
    dataDir: "/tmp",
    appVersion: "1.0.0",
    toolchains: {} as never,
    db: { prepare: vi.fn() },
  });
  (port as any).runtimePromise = Promise.resolve(runtime);
  return { port, sessionRepository, request, saveSessionData };
};

const streamTurn = (port: AcpProviderExecutionPort, assistantMessageId: string, updates: Array<object>) => {
  for (const update of updates) {
    (port as any).recordTurnAnchor("conv-1", assistantMessageId, { sessionId: "acp-source", update });
  }
};

describe("ACP per-message fork", () => {
  it("forks the agent at the cursor ending the target turn and copies the transcript", async () => {
    const { port, sessionRepository, request, saveSessionData } = createPort();
    streamTurn(port, "assistant-1", [
      { sessionUpdate: "agent_message_chunk", messageId: "m1" },
      { sessionUpdate: "tool_call", toolCallId: "t1" },
      { sessionUpdate: "agent_message_chunk", messageId: "m2" },
    ]);
    streamTurn(port, "assistant-2", [{ sessionUpdate: "agent_message_chunk", messageId: "m3" }]);
    (port as any).sessionCursors.set("conv-1", [
      { cursorId: "c-m1", forkable: true, anchorType: "agent_message", anchorId: "m1", position: "after" },
      { cursorId: "c-m2-before", forkable: true, anchorType: "agent_message", anchorId: "m2", position: "before" },
      { cursorId: "c-m2", forkable: true, anchorType: "agent_message", anchorId: "m2", position: "after" },
      { cursorId: "c-m3", forkable: true, anchorType: "agent_message", anchorId: "m3", position: "after" },
    ]);

    const forked = await port.forkAcpSessionAtMessage("conv-1", "assistant-1");

    expect(forked?.id).toBe("fork-1");
    const forkCall = request.mock.calls.find(([method]) => method === acpMethods.agent.session.fork);
    expect((forkCall as unknown as [string, { cursorId: string }])[1].cursorId).toBe("c-m2");
    expect(sessionRepository.forkSession).toHaveBeenCalledWith("conv-1", "assistant-1", undefined);
    expect(saveSessionData).toHaveBeenCalledWith("fork-1", "agent-1", "acp-forked", "/work", "idle", {
      forkedFrom: "conv-1",
      forkedCursorId: "c-m2",
    });
  });

  it("falls back to the transcript when the final anchor has no cursor", async () => {
    const { port, request } = createPort();
    streamTurn(port, "assistant-1", [
      { sessionUpdate: "tool_call", toolCallId: "t1" },
      { sessionUpdate: "agent_message_chunk", messageId: "m2" },
    ]);
    (port as any).sessionCursors.set("conv-1", [
      { cursorId: "c-t1", forkable: true, anchorType: "tool_call", anchorId: "t1", position: "after" },
    ]);

    expect(await port.forkAcpSessionAtMessage("conv-1", "assistant-1")).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it("discards a cursor when trailing reply content has no anchor ID", async () => {
    const { port, request } = createPort();
    streamTurn(port, "assistant-1", [
      { sessionUpdate: "agent_message_chunk", messageId: "m1" },
      { sessionUpdate: "agent_message_chunk" },
    ]);
    (port as any).sessionCursors.set("conv-1", [
      { cursorId: "c-m1", forkable: true, anchorType: "agent_message", anchorId: "m1", position: "after" },
    ]);
    expect(await port.forkAcpSessionAtMessage("conv-1", "assistant-1")).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it("returns null (transcript-copy fallback) when no cursor covers the turn", async () => {
    const { port, sessionRepository } = createPort();
    streamTurn(port, "assistant-1", [{ sessionUpdate: "agent_message_chunk", messageId: "m1" }]);
    (port as any).sessionCursors.set("conv-1", [
      { cursorId: "c-other", forkable: true, anchorType: "agent_message", anchorId: "elsewhere" },
    ]);

    expect(await port.forkAcpSessionAtMessage("conv-1", "assistant-1")).toBeNull();
    expect(await port.forkAcpSessionAtMessage("conv-1", "unknown-message")).toBeNull();
    expect(sessionRepository.forkSession).not.toHaveBeenCalled();
  });

  it("returns null when the agent process is unbound or session/fork fails", async () => {
    for (const options of [{ bound: false }, { forkFails: true }]) {
      const { port, sessionRepository } = createPort(options);
      streamTurn(port, "assistant-1", [{ sessionUpdate: "agent_message_chunk", messageId: "m1" }]);
      (port as any).sessionCursors.set("conv-1", [
        { cursorId: "c-m1", forkable: true, anchorType: "agent_message", anchorId: "m1", position: "after" },
      ]);

      expect(await port.forkAcpSessionAtMessage("conv-1", "assistant-1")).toBeNull();
      expect(sessionRepository.forkSession).not.toHaveBeenCalled();
    }
  });
});
