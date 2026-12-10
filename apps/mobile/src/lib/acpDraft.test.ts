import { describe, expect, test } from "bun:test";
import { ensureAcpDraft } from "./acpDraft";
import type { ArgosClient } from "./argos";

describe("ACP draft session", () => {
  test("asks the daemon for the agent's draft in the project folder", async () => {
    const calls: Array<{ name: string; input: unknown }> = [];
    const client = {
      route: (name: string, input: unknown) => {
        calls.push({ name, input });
        return Promise.resolve({
          isolated: true,
          session: { id: " draft-1 ", agentId: "command-code", projectDir: "/code/app" },
        });
      },
    } as unknown as ArgosClient;

    expect(await ensureAcpDraft(client, "command-code", "/code/app")).toEqual({
      sessionId: "draft-1",
      agentId: "command-code",
      projectDir: "/code/app",
    });
    expect(calls).toEqual([
      { name: "sessions.ensureAcpDraft", input: { agentId: "command-code", projectDir: "/code/app", isolated: true } },
    ]);
  });

  test("is null when the daemon has no session for it", async () => {
    const client = { route: () => Promise.resolve({ session: null }) } as unknown as ArgosClient;
    expect(await ensureAcpDraft(client, "command-code", "/code/app")).toBeNull();

    const empty = { route: () => Promise.resolve({ isolated: true, session: { id: "  " } }) } as unknown as ArgosClient;
    expect(await ensureAcpDraft(empty, "command-code", "/code/app")).toBeNull();
  });

  test("ignores an older daemon’s shared draft", async () => {
    const client = { route: () => Promise.resolve({ session: { id: "shared" } }) } as unknown as ArgosClient;
    expect(await ensureAcpDraft(client, "command-code", "/code/app")).toBeNull();
  });

  test("is null, not a throw, when the agent can't start", async () => {
    // A missing install or a pending login must only cost the chips, not the chat.
    const client = {
      route: () => Promise.reject(new Error("agent not installed")),
    } as unknown as ArgosClient;
    expect(await ensureAcpDraft(client, "command-code", "/code/app")).toBeNull();
  });
});
