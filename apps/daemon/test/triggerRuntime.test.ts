import { describe, expect, it, vi } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { DaemonTriggerRuntime } from "../src/host/daemonTriggerRuntime";

function createHarness() {
  const db = new Database(":memory:");
  const create = vi.fn(async () => ({ id: "session-1" }));
  const sendMessage = vi.fn(async () => ({ requestId: "r", messageId: "m" }));
  const publish = vi.fn();
  const runtime = new DaemonTriggerRuntime({
    db,
    eventPublisher: { publish, subscribe: () => () => undefined } as never,
    sessionRepository: {
      create,
      get: vi.fn(async () => ({ id: "session-1" })),
      list: vi.fn(async () => []),
      activate: vi.fn(),
      deactivate: vi.fn(),
      getActive: vi.fn(async () => null),
      setRestricted: vi.fn(async () => undefined),
      queuePendingInput: vi.fn(async () => ({})),
    } as never,
    providerExecutionPort: {
      sendMessage,
      getActiveGeneration: () => null,
    } as never,
  });
  return { runtime, create, sendMessage, publish };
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

    expect(harness.create).toHaveBeenCalledWith({ agentId: "argos", message: "", restricted: true }, -1);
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
