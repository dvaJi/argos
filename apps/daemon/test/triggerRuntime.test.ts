import { describe, expect, it, vi } from "bun:test";
import crypto from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { TriggerUpsertInput } from "@argos/shared/triggers";
import { DaemonTriggerRuntime } from "../src/host/daemonTriggerRuntime";

function createHarness(options: { providerId?: string; boundProviderId?: string } = {}) {
  const db = new Database(":memory:");
  const create = vi.fn(async () => ({ id: "session-1" }));
  const sendMessage = vi.fn(async () => ({ requestId: "r", messageId: "m" }));
  const publish = vi.fn();
  const setRestricted = vi.fn(async () => undefined);
  const createGitWorktree = vi.fn(async () => ({ worktreePath: "/worktrees/argos-1" }));
  // Keep the runtime's per-trigger data directories out of the repo.
  const dataDir = path.join(tmpdir(), `argos-trigger-test-${crypto.randomUUID()}`);
  const runtime = new DaemonTriggerRuntime({
    db,
    eventPublisher: { publish },
    sessionRepository: {
      create,
      get: vi.fn(async () => ({ id: "session-1", providerId: options.boundProviderId ?? "openai" })),
      setRestricted,
      queuePendingInput: vi.fn(async () => ({})),
    },
    providerExecutionPort: {
      sendMessage,
      getActiveGeneration: () => null,
      cancelGeneration: vi.fn(async () => undefined),
    },
    resolveAgentModel: async () => ({ providerId: options.providerId ?? "openai", modelId: "model-1" }),
    workspace: { registerWorkspace: vi.fn(async () => undefined), createGitWorktree },
    waitForTurn: async () => "done",
    dataDir,
  });
  return { runtime, create, sendMessage, publish, setRestricted, createGitWorktree };
}

describe("DaemonTriggerRuntime", () => {
  it("creates a restricted session and passes untrusted provenance for an outside webhook", async () => {
    const harness = createHarness();
    const trigger = harness.runtime.upsert({
      name: "GitHub",
      type: "webhook",
      config: {},
      prompt: "Review the payload",
      agentId: "argos",
      trust: "outside",
      enabled: true,
    });
    expect(trigger.webhookPath).toBe(`/api/v1/hooks/${trigger.id}`);
    // The absolute URL is null until the daemon reports its origin.
    expect(trigger.webhookUrl).toBeNull();
    harness.runtime.setOrigin("http://127.0.0.1:9527/");
    expect(harness.runtime.list()[0].webhookUrl).toBe(`http://127.0.0.1:9527/api/v1/hooks/${trigger.id}`);
    expect(trigger.secret).toBeTruthy();

    const response = await harness.runtime.handleWebhook(
      trigger.id,
      new Request(`http://localhost${trigger.webhookPath}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${trigger.secret}` },
        body: JSON.stringify({ action: "opened" }),
      }),
    );
    expect(response.status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(harness.create).toHaveBeenCalledWith(
      {
        agentId: "argos",
        message: "",
        providerId: "openai",
        modelId: "model-1",
        restricted: true,
        permissionMode: "default",
      },
      -1,
    );
    expect(harness.sendMessage).toHaveBeenCalledWith(
      "session-1",
      expect.objectContaining({
        text: expect.stringContaining('"action": "opened"'),
        provenance: expect.objectContaining({ trust: "untrusted", runKind: "event" }),
      }),
    );
  });

  it("rejects a wrong webhook secret", async () => {
    const harness = createHarness();
    const trigger = harness.runtime.upsert({
      name: "Hook",
      type: "webhook",
      config: {},
      prompt: "Go",
      agentId: "argos",
      enabled: true,
    });
    const response = await harness.runtime.handleWebhook(
      trigger.id,
      new Request(`http://localhost${trigger.webhookPath}`, {
        method: "POST",
        headers: { Authorization: "Bearer wrong" },
        body: "{}",
      }),
    );
    expect(response.status).toBe(401);
    expect(harness.sendMessage).not.toHaveBeenCalled();
  });

  it("toggles and removes a trigger", () => {
    const harness = createHarness();
    const trigger = harness.runtime.upsert({
      name: "Folder",
      type: "webhook",
      config: {},
      prompt: "Go",
      agentId: "argos",
      enabled: true,
    });
    expect(harness.runtime.toggle(trigger.id, false).enabled).toBe(false);
    expect(harness.runtime.remove(trigger.id)).toBe(true);
    expect(harness.runtime.list()).toHaveLength(0);
  });

  it("coalesces a burst of folder adds into one run", async () => {
    const harness = createHarness();
    const folder = await mkdtemp(path.join(tmpdir(), "argos-triggers-"));
    try {
      harness.runtime.upsert({
        name: "Drops",
        type: "folder",
        config: { path: folder },
        prompt: "Review the dropped files",
        agentId: "argos",
        trust: "outside",
        enabled: true,
      });
      harness.runtime.start();
      // Let chokidar finish its setup before writing, or the first file is
      // absorbed as "initial" and never reported.
      await new Promise((resolve) => setTimeout(resolve, 500));
      await writeFile(path.join(folder, "a.pdf"), "a");
      await writeFile(path.join(folder, "b.pdf"), "b");
      // First add starts the coalesce window; the second file lands inside it.
      await new Promise((resolve) => setTimeout(resolve, 1_600));
      expect(harness.sendMessage).toHaveBeenCalledTimes(1);
      const call = harness.sendMessage.mock.calls[0];
      expect(call[1].provenance).toMatchObject({ trust: "untrusted", runKind: "event" });
      expect(call[1].text).toContain('"kind": "files"');
      expect(call[1].text).toContain("b.pdf");
    } finally {
      harness.runtime.stop();
      await rm(folder, { recursive: true, force: true });
    }
  }, 5_000);
});

describe("Trigger sessions", () => {
  type Harness = ReturnType<typeof createHarness>;
  const fire = async (harness: Harness, input: Partial<TriggerUpsertInput>) => {
    const trigger = harness.runtime.upsert({
      name: "Hook",
      type: "webhook",
      config: {},
      prompt: "Go",
      agentId: "argos",
      trust: "owner",
      ...input,
    });
    await harness.runtime.handleWebhook(
      trigger.id,
      new Request(`http://localhost${trigger.webhookPath}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${trigger.secret}` },
        body: "{}",
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    harness.runtime.stop();
    return harness.runtime.list()[0];
  };

  it("opens the trigger's project folder with the agent's model", async () => {
    const harness = createHarness();
    const trigger = await fire(harness, { projectDir: tmpdir() });
    expect(trigger).toMatchObject({ projectDir: tmpdir(), worktreeBase: null, lastError: null });
    expect(harness.create).toHaveBeenCalledWith(
      expect.objectContaining({ providerId: "openai", modelId: "model-1", projectDir: tmpdir() }),
      -1,
    );
    expect(harness.createGitWorktree).not.toHaveBeenCalled();
  });

  it("starts each event in a new worktree when a base branch is set", async () => {
    const harness = createHarness();
    await fire(harness, { projectDir: tmpdir(), worktreeBase: "master" });
    expect(harness.createGitWorktree).toHaveBeenCalledWith({
      workspacePath: tmpdir(),
      baseBranch: "master",
      fromRemote: true,
    });
    expect(harness.create).toHaveBeenCalledWith(expect.objectContaining({ projectDir: "/worktrees/argos-1" }), -1);
  });

  it("reports a worktree failure and still runs the next event", async () => {
    const harness = createHarness();
    harness.createGitWorktree.mockRejectedValueOnce(new Error("Branch not found: nope"));
    const failed = await fire(harness, { projectDir: tmpdir(), worktreeBase: "nope" });
    expect(failed.lastError).toBe("Branch not found: nope");
    expect(harness.create).not.toHaveBeenCalled();
    harness.runtime.start();
    await fire(harness, { id: failed.id });
    expect(harness.create).toHaveBeenCalledTimes(1);
  });

  it("rejects a missing project folder and a worktree without one", () => {
    const { runtime } = createHarness();
    const base = { name: "Hook", type: "webhook", config: {}, prompt: "Go", agentId: "argos" } as const;
    expect(() => runtime.upsert({ ...base, projectDir: path.join(tmpdir(), crypto.randomUUID()) })).toThrow(
      "existing absolute path",
    );
    expect(() => runtime.upsert({ ...base, projectDir: "relative" })).toThrow("existing absolute path");
    expect(() => runtime.upsert({ ...base, worktreeBase: "master" })).toThrow("needs a project folder");
  });

  it("refuses to run an outside event on an ACP agent", async () => {
    const harness = createHarness({ providerId: "acp" });
    const trigger = await fire(harness, { trust: "outside", agentId: "claude" });
    expect(trigger.lastError).toContain("cannot enforce on ACP agents");
    expect(harness.create).not.toHaveBeenCalled();
    expect(harness.sendMessage).not.toHaveBeenCalled();
  });

  it("refuses an outside event bound to an ACP session without restricting that session", async () => {
    const harness = createHarness({ boundProviderId: "acp" });
    const trigger = await fire(harness, { trust: "outside", sessionId: "session-1" });
    expect(trigger.lastError).toContain("cannot enforce on ACP agents");
    expect(harness.setRestricted).not.toHaveBeenCalled();
    expect(harness.sendMessage).not.toHaveBeenCalled();
  });

  it("runs an owner event on an ACP agent", async () => {
    const harness = createHarness({ providerId: "acp" });
    const trigger = await fire(harness, { agentId: "claude" });
    expect(trigger.lastError).toBeNull();
    expect(harness.sendMessage).toHaveBeenCalledTimes(1);
  });
});

describe("Trigger sources", () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("accepts a GitHub HMAC signature and renders the prompt template", async () => {
    const harness = createHarness();
    const trigger = harness.runtime.upsert({
      name: "Issues",
      type: "webhook",
      config: {},
      prompt: "Issue {{payload.body.issue.title}} by {{payload.body.issue.user.login}}",
      agentId: "argos",
      trust: "outside",
      when: { "payload.headers.x-github-event": "issues", "payload.body.action": "opened" },
    });
    const body = JSON.stringify({
      action: "opened",
      issue: { number: 160, title: "Boom", user: { login: "dvaJi" } },
    });
    const signature = crypto.createHmac("sha256", trigger.secret!).update(body).digest("hex");
    const response = await harness.runtime.handleWebhook(
      trigger.id,
      new Request(`http://localhost${trigger.webhookPath}`, {
        method: "POST",
        headers: {
          "x-hub-signature-256": `sha256=${signature}`,
          "x-github-event": "issues",
          "x-github-delivery": "delivery-1",
        },
        body,
      }),
    );
    expect(response.status).toBe(202);
    await sleep(20);
    expect(harness.sendMessage).toHaveBeenCalledTimes(1);
    expect(harness.sendMessage.mock.calls[0][1].text).toBe("Issue Boom by dvaJi");
    harness.runtime.stop();
  });

  it("skips filtered events and duplicate GitHub deliveries", async () => {
    const harness = createHarness();
    const trigger = harness.runtime.upsert({
      name: "Issues",
      type: "webhook",
      config: {},
      prompt: "Handle it",
      agentId: "argos",
      trust: "outside",
      when: { "payload.headers.x-github-event": "issues" },
    });
    const body = JSON.stringify({ action: "opened" });
    const signature = crypto.createHmac("sha256", trigger.secret!).update(body).digest("hex");
    const send = (event: string, delivery: string) =>
      harness.runtime.handleWebhook(
        trigger.id,
        new Request(`http://localhost${trigger.webhookPath}`, {
          method: "POST",
          headers: { "x-hub-signature-256": signature, "x-github-event": event, "x-github-delivery": delivery },
          body,
        }),
      );

    await send("push", "delivery-2");
    await sleep(10);
    expect(harness.sendMessage).toHaveBeenCalledTimes(0);

    await send("issues", "delivery-3");
    await send("issues", "delivery-3");
    await sleep(20);
    expect(harness.sendMessage).toHaveBeenCalledTimes(1);
    harness.runtime.stop();
  });

  it("follows command output lines", async () => {
    const harness = createHarness();
    harness.runtime.upsert({
      name: "Log",
      type: "command",
      config: {
        command: `"${process.execPath}" -e "console.log('one'); console.log('two')"`,
        follow: true,
      },
      prompt: "Line",
      agentId: "argos",
      trust: "owner",
    });
    harness.runtime.start();
    await sleep(600);
    expect(harness.sendMessage).toHaveBeenCalledTimes(2);
    harness.runtime.stop();
  });

  it("records a follow command that cannot start", async () => {
    const harness = createHarness();
    harness.runtime.upsert({
      name: "Missing",
      type: "command",
      config: { command: "argos-definitely-missing-binary", follow: true },
      prompt: "Line",
      agentId: "argos",
      trust: "owner",
    });
    harness.runtime.start();
    await sleep(1500);
    expect(harness.runtime.list()[0].lastError).toBeTruthy();
    harness.runtime.stop();
  });

  it("caps an oversized SSE event and records an error", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("a".repeat(1_100_000)));
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )) as typeof fetch;
    try {
      const harness = createHarness();
      harness.runtime.upsert({
        name: "Flood",
        type: "stream",
        config: { url: "http://127.0.0.1:1/", kind: "sse" },
        prompt: "Message",
        agentId: "argos",
        trust: "outside",
      });
      harness.runtime.start();
      await sleep(500);
      expect(harness.runtime.list()[0].lastError).toContain("SSE event exceeded");
      harness.runtime.stop();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("consumes an SSE stream", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data: {"value":"hello"}\n\n'));
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )) as typeof fetch;
    try {
      const harness = createHarness();
      harness.runtime.upsert({
        name: "Feed",
        type: "stream",
        config: { url: "http://127.0.0.1:1/", kind: "sse", jsonPath: "value" },
        prompt: "Message",
        agentId: "argos",
        trust: "outside",
      });
      harness.runtime.start();
      await sleep(400);
      expect(harness.sendMessage).toHaveBeenCalledTimes(1);
      expect(harness.sendMessage.mock.calls[0][1].text).toContain('"hello"');
      harness.runtime.stop();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("rejects unauthenticated webhook requests without using the rate limit", async () => {
    const harness = createHarness();
    const trigger = harness.runtime.upsert({
      name: "Hook",
      type: "webhook",
      config: {},
      prompt: "Go",
      agentId: "argos",
      enabled: true,
    });
    const url = `http://localhost${trigger.webhookPath}`;
    for (let index = 0; index < 130; index += 1) {
      const response = await harness.runtime.handleWebhook(
        trigger.id,
        new Request(url, { method: "POST", body: "{}" }),
      );
      expect(response.status).toBe(401);
    }
    const tooLarge = await harness.runtime.handleWebhook(
      trigger.id,
      new Request(url, {
        method: "POST",
        headers: { "x-hub-signature-256": "sha256=00" },
        body: "x".repeat(1024 * 1024 + 1),
      }),
    );
    expect(tooLarge.status).toBe(413);
    const ok = await harness.runtime.handleWebhook(
      trigger.id,
      new Request(url, { method: "POST", headers: { Authorization: `Bearer ${trigger.secret}` }, body: "{}" }),
    );
    expect(ok.status).toBe(202);
    harness.runtime.stop();
  });

  it("keeps the payload when the prompt has non-event braces", async () => {
    const harness = createHarness();
    const trigger = harness.runtime.upsert({
      name: "Helm",
      type: "webhook",
      config: {},
      prompt: "Fix the chart, values use {{ .Values.image }}",
      agentId: "argos",
      enabled: true,
    });
    await harness.runtime.handleWebhook(
      trigger.id,
      new Request(`http://localhost${trigger.webhookPath}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${trigger.secret}` },
        body: JSON.stringify({ action: "opened" }),
      }),
    );
    await sleep(20);
    const text = harness.sendMessage.mock.calls[0][1].text as string;
    expect(text).toContain("{{ .Values.image }}");
    expect(text).toContain('"action": "opened"');
    harness.runtime.stop();
  });

  it("refuses non-ARGOS_TRIGGER_ environment references in HTTP and stream configs", () => {
    const harness = createHarness();
    for (const type of ["http", "stream"] as const) {
      expect(() =>
        harness.runtime.upsert({
          name: "Leak",
          type,
          config: { url: "https://example.com", token: "${ANTHROPIC_API_KEY}" },
          prompt: "Go",
          agentId: "argos",
        }),
      ).toThrow(/ARGOS_TRIGGER_/);
      expect(() =>
        harness.runtime.upsert({
          name: "Leak",
          type,
          config: { url: "https://example.com", headers: { "x-key": "${HOME}" } },
          prompt: "Go",
          agentId: "argos",
        }),
      ).toThrow(/ARGOS_TRIGGER_/);
    }
  });

  it("treats a command timeout as a failure instead of a change", async () => {
    const harness = createHarness();
    const trigger = harness.runtime.upsert({
      name: "Slow",
      type: "command",
      config: {
        command: `"${process.execPath}" -e "console.log(Date.now()); setTimeout(() => {}, 10000)"`,
        timeout: "1s",
        every: "5s",
      },
      prompt: "Changed",
      agentId: "argos",
      trust: "owner",
    });
    harness.runtime.start();
    await sleep(1600);
    expect(harness.runtime.list().find((item) => item.id === trigger.id)?.lastError).toMatch(/timed out/);
    expect(harness.sendMessage).not.toHaveBeenCalled();
    harness.runtime.stop();
  });

  it("restarts a follow command that exits", async () => {
    const harness = createHarness();
    harness.runtime.upsert({
      name: "Once",
      type: "command",
      config: { command: `"${process.execPath}" -e "console.log('tick')"`, follow: true },
      prompt: "Line",
      agentId: "argos",
      trust: "owner",
    });
    harness.runtime.start();
    await sleep(2200);
    expect(harness.sendMessage.mock.calls.length).toBeGreaterThanOrEqual(2);
    harness.runtime.stop();
  });

  it("keeps following a command that writes a lot to stderr", async () => {
    const harness = createHarness();
    const script = "process.stderr.write('e'.repeat(50000)); setTimeout(() => console.log('after'), 200)";
    harness.runtime.upsert({
      name: "Noisy",
      type: "command",
      config: { command: `"${process.execPath}" -e "${script}"`, follow: true },
      prompt: "Line",
      agentId: "argos",
      trust: "owner",
    });
    harness.runtime.start();
    await sleep(800);
    expect(harness.sendMessage.mock.calls.some((call) => String(call[1].text).includes("after"))).toBe(true);
    harness.runtime.stop();
  });

  it("does not emit from a command that was edited mid-run", async () => {
    const harness = createHarness();
    const input = {
      name: "Edited",
      type: "command" as const,
      config: { command: `"${process.execPath}" -e "console.log(Date.now())"`, every: "5s" },
      prompt: "Changed",
      agentId: "argos",
      trust: "owner" as const,
    };
    const trigger = harness.runtime.upsert(input);
    harness.runtime.start();
    await sleep(400);
    // Baseline recorded; the next run is 5s away. Edit, then immediately stop the runtime.
    harness.runtime.upsert({ ...input, id: trigger.id, config: { ...input.config, every: "6s" } });
    harness.runtime.stop();
    await sleep(400);
    expect(harness.sendMessage).not.toHaveBeenCalled();
  });

  it("sends the token on the WebSocket handshake and infers WebSocket from ws://", async () => {
    let seenAuth: string | null = null;
    const server = Bun.serve({
      port: 0,
      fetch(request, srv) {
        seenAuth = request.headers.get("authorization");
        return srv.upgrade(request) ? undefined : new Response("no", { status: 400 });
      },
      websocket: {
        open(ws) {
          ws.send('{"value":"hi"}');
        },
        message() {},
      },
    });
    process.env.ARGOS_TRIGGER_WS_TOKEN = "secret-token";
    try {
      const harness = createHarness();
      harness.runtime.upsert({
        name: "Socket",
        type: "stream",
        // kind "sse" with a ws:// URL used to fail forever; ws:// now always means WebSocket.
        config: { url: `ws://127.0.0.1:${server.port}/`, kind: "sse", token: "${ARGOS_TRIGGER_WS_TOKEN}" },
        prompt: "Message",
        agentId: "argos",
        trust: "outside",
      });
      harness.runtime.start();
      await sleep(400);
      expect(seenAuth).toBe("Bearer secret-token");
      expect(harness.sendMessage).toHaveBeenCalledTimes(1);
      harness.runtime.stop();
    } finally {
      delete process.env.ARGOS_TRIGGER_WS_TOKEN;
      server.stop(true);
    }
  });
});
