import { describe, expect, it } from "bun:test";
import { DaemonPushNotifier, findNewPrompt, toNtfyBody, toSettingsView } from "../src/host/daemonPushNotifier";

type Handler = (payload: unknown) => void;

function setup(sessions: Record<string, { title: string; sessionKind?: string }> = {}) {
  const handlers = new Map<string, Handler>();
  const stored = new Map<string, unknown>();
  const sent: Array<{ url: string; body: any; headers: Record<string, string> }> = [];
  const notifier = new DaemonPushNotifier({
    settings: {
      getSetting: <T>(key: string) => stored.get(key) as T | undefined,
      setSetting: (key, value) => void stored.set(key, value),
    },
    eventPublisher: {
      publish: () => {},
      subscribe: (name, handler) => {
        handlers.set(name, handler);
        return () => handlers.delete(name);
      },
    },
    sessions: { get: async (id) => sessions[id] ?? null },
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch,
  });
  notifier.start();
  const emit = async (name: string, payload: unknown) => {
    handlers.get(name)?.(payload);
    // Handlers are async: let the lookup and the send settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { notifier, emit, sent, handlers };
}

const permissionBlock = (id: string, status = "pending") => ({
  type: "action",
  action_type: "tool_call_permission",
  status,
  tool_call: { id, name: "bash" },
});

describe("DaemonPushNotifier", () => {
  it("keeps a random topic and hides the token", () => {
    const { notifier } = setup();
    const first = notifier.getSettings();
    expect(first.enabled).toBe(false);
    expect(first.topic).toMatch(/^argos-[0-9a-f]{32}$/);
    expect(notifier.getSettings().topic).toBe(first.topic);
    const updated = notifier.setSettings({ enabled: true, token: "secret", server: "https://push.example.com/" });
    expect(updated.server).toBe("https://push.example.com");
    expect(toSettingsView(updated)).not.toHaveProperty("token");
    expect(toSettingsView(updated).hasToken).toBe(true);
  });

  it("pushes nothing while off", async () => {
    const { emit, sent } = setup({ s1: { title: "Fix bug" } });
    await emit("sessions.status.changed", { sessionId: "s1", status: "done", reason: "generation-completed" });
    expect(sent).toHaveLength(0);
  });

  it("pushes a pending prompt once, with a link to the chat", async () => {
    const { notifier, emit, sent } = setup({ s1: { title: "Fix bug" } });
    notifier.setSettings({ enabled: true });
    await emit("chat.stream.updated", { sessionId: "s1", blocks: [permissionBlock("t1")] });
    await emit("chat.stream.updated", { sessionId: "s1", blocks: [permissionBlock("t1")] });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("https://ntfy.sh/");
    expect(sent[0]?.body.title).toBe("Fix bug wants permission");
    expect(sent[0]?.body.click).toBe("argos://chat/s1");
    expect(sent[0]?.body.priority).toBe(4);
  });

  it("pushes finished-unseen and failed turns, not viewed ones or subagents", async () => {
    const { notifier, emit, sent } = setup({ s1: { title: "Fix bug" }, sub: { title: "x", sessionKind: "subagent" } });
    notifier.setSettings({ enabled: true });
    await emit("sessions.status.changed", { sessionId: "s1", status: "idle", reason: "generation-completed" });
    await emit("sessions.status.changed", { sessionId: "sub", status: "done", reason: "generation-completed" });
    expect(sent).toHaveLength(0);
    await emit("sessions.status.changed", { sessionId: "s1", status: "done", reason: "generation-completed" });
    await emit("sessions.status.changed", { sessionId: "s1", status: "error", reason: "generation-failed" });
    expect(sent.map((entry) => entry.body.tags[0])).toEqual(["white_check_mark", "x"]);
  });

  it("respects the per-event switches", async () => {
    const { notifier, emit, sent } = setup({ s1: { title: "Fix bug" } });
    notifier.setSettings({ enabled: true, events: { finished: false } });
    await emit("sessions.status.changed", { sessionId: "s1", status: "done", reason: "generation-completed" });
    await emit("scheduledTasks.notification", { id: "n", title: "Standup", body: "Time" });
    expect(sent.map((entry) => entry.body.title)).toEqual(["Standup"]);
  });

  it("sends the token as a bearer header", async () => {
    const { notifier, sent } = setup();
    notifier.setSettings({ token: "tk_1" });
    expect(await notifier.sendTest()).toEqual({ sent: true, error: null });
    expect(sent[0]?.headers.Authorization).toBe("Bearer tk_1");
  });
});

describe("findNewPrompt", () => {
  it("skips answered and already pushed prompts", () => {
    const seen = new Set(["t1"]);
    expect(findNewPrompt([permissionBlock("t1"), permissionBlock("t2", "granted")], seen)).toBeNull();
    expect(findNewPrompt([permissionBlock("t3")], seen)?.id).toBe("t3");
  });

  it("builds the ntfy body without a click link for general pushes", () => {
    const body = toNtfyBody({ topic: "t" }, { title: "A", message: "B", tags: [], priority: 3, sessionId: null });
    expect(body).toEqual({ topic: "t", title: "A", message: "B", tags: [], priority: 3 });
  });
});
