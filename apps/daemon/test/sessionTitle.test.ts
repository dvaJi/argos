import { describe, expect, it, vi } from "bun:test";
import { Database } from "bun:sqlite";
import { unsafeCoerce } from "@argos/shared/lib/coerce";
import { BunSessionRepository } from "../src/host/bun-session-repository";
import { createTurnRouter } from "../src/host/providerDrivers";
import { provisionalTitle, sanitizeGeneratedTitle } from "../src/host/sessionTitle";
import { SessionTitleService } from "../src/host/sessionTitleService";
import type { SessionTitleServiceDeps } from "../src/host/sessionTitleService";
import { TurnCoordinator } from "../src/host/turnCoordinator";

type RouterDriver = Awaited<ReturnType<Parameters<typeof createTurnRouter>[0]["driverFor"]>>;

const FIRST_MESSAGE =
  "the login page keeps redirecting me back after I sign in with google, can you look into it please?";
const CHEAP = { providerId: "openai", modelId: "cheap" };
const CHAT = { providerId: "anthropic", modelId: "big" };

function setup(overrides: Partial<SessionTitleServiceDeps> = {}, config: Record<string, unknown> = {}) {
  const publish = vi.fn();
  const repo = new BunSessionRepository(
    new Database(":memory:"),
    unsafeCoerce<ConstructorParameters<typeof BunSessionRepository>[1]>({ publish, subscribe: () => () => undefined }),
  );
  const generateCompletion = vi.fn(async (_input: { providerId: string; modelId: string }) => "Google Login Redirect");
  const pushAcpSessionTitle = vi.fn(async () => undefined);
  const service = new SessionTitleService({
    sessionRepository: repo,
    configPresenter: { resolveArgosAgentConfig: async () => config, getDefaultModel: () => undefined },
    generateCompletion,
    pushAcpSessionTitle,
    ...overrides,
  });
  const say = (sessionId: string, text: string, files: Array<{ name: string }> = []) =>
    repo.addMessage(sessionId, "user", JSON.stringify({ text, files }));
  const start = async (message = FIRST_MESSAGE, model = CHAT) => {
    const session = await repo.create({ agentId: "argos", message, ...model }, -1);
    await say(session.id, message);
    return session.id;
  };
  const title = async (sessionId: string) => (await repo.get(sessionId))?.title;
  return { repo, publish, service, generateCompletion, pushAcpSessionTitle, say, start, title };
}

describe("SessionTitleService", () => {
  it("names a chat from its first message and tells clients", async () => {
    const t = setup();
    const id = await t.start();
    expect(await t.title(id)).toBe(provisionalTitle(FIRST_MESSAGE));
    t.publish.mockClear();

    await t.service.generateForFirstMessage(id);

    expect(await t.title(id)).toBe("Google Login Redirect");
    expect(t.publish).toHaveBeenCalledWith("sessions.updated", expect.objectContaining({ sessionIds: [id] }));
    expect(t.pushAcpSessionTitle).not.toHaveBeenCalled();
  });

  it("leaves later messages, chosen titles and forks alone", async () => {
    const t = setup();
    const later = await t.start();
    await t.say(later, "and the logout too");
    const renamed = await t.start();
    await t.repo.rename(renamed, "My title");
    const source = await t.start();
    const [message] = await t.repo.listMessages(source);
    const fork = await t.repo.forkSession(source, message!.id);

    for (const id of [later, renamed, fork.id]) {
      await t.service.generateForFirstMessage(id);
    }

    expect(t.generateCompletion).not.toHaveBeenCalled();
    expect(await t.title(renamed)).toBe("My title");
  });

  it("keeps a title the user sets while the model is answering", async () => {
    const answer = Promise.withResolvers<string>();
    const t = setup({ generateCompletion: () => answer.promise });
    const id = await t.start();
    const done = t.service.generateForFirstMessage(id);
    await t.repo.rename(id, "Mine");
    answer.resolve("Generated");
    await done;
    expect(await t.title(id)).toBe("Mine");
  });

  it("names a chat that was created without a message", async () => {
    const t = setup();
    const session = await t.repo.create({ agentId: "argos", message: "", ...CHAT }, -1);
    await t.say(session.id, FIRST_MESSAGE);
    await t.service.generateForFirstMessage(session.id);
    expect(await t.title(session.id)).toBe("Google Login Redirect");
  });

  it("tries the assistant model first, then the chat's model", async () => {
    const tried: Array<string> = [];
    const t = setup(
      {
        generateCompletion: async ({ modelId }) => {
          tried.push(modelId);
          if (modelId === "cheap") {
            throw new Error("no key");
          }
          return "Second Try";
        },
      },
      { assistantModel: CHEAP },
    );
    const id = await t.start();
    await t.service.generateForFirstMessage(id);
    expect(tried).toEqual(["cheap", "big"]);
    expect(await t.title(id)).toBe("Second Try");
  });

  it("uses the app's model for ACP chats and mirrors the title to the agent", async () => {
    const t = setup({}, { defaultModelPreset: CHEAP });
    const id = await t.start(FIRST_MESSAGE, { providerId: "acp", modelId: "claude-code" });
    await t.service.generateForFirstMessage(id);
    expect(t.generateCompletion).toHaveBeenCalledTimes(1);
    expect(t.generateCompletion.mock.calls[0]?.[0]).toMatchObject(CHEAP);
    expect(t.pushAcpSessionTitle).toHaveBeenCalledWith(id, "Google Login Redirect");
  });

  it("falls back to the ACP agent's own title, ignoring an echoed prompt", async () => {
    const t = setup();
    const id = await t.start(FIRST_MESSAGE, { providerId: "acp", modelId: "claude-code" });
    await t.service.generateForFirstMessage(id);
    expect(t.generateCompletion).not.toHaveBeenCalled();

    await t.service.adoptAgentTitle(id, `${FIRST_MESSAGE.slice(0, 40)}…`);
    expect(await t.title(id)).toBe(provisionalTitle(FIRST_MESSAGE));
    await t.service.adoptAgentTitle(id, "Fix OAuth redirect loop");
    expect(await t.title(id)).toBe("Fix OAuth redirect loop");
    await t.service.adoptAgentTitle(id, "Another title");
    expect(await t.title(id)).toBe("Fix OAuth redirect loop");
  });

  it("uses an agent title that arrived while the model was failing", async () => {
    const answer = Promise.withResolvers<string>();
    const t = setup({ generateCompletion: () => answer.promise }, { assistantModel: CHEAP });
    const id = await t.start(FIRST_MESSAGE, { providerId: "acp", modelId: "claude-code" });
    const done = t.service.generateForFirstMessage(id);
    await t.service.adoptAgentTitle(id, "Agent title");
    expect(await t.title(id)).toBe(provisionalTitle(FIRST_MESSAGE));
    answer.reject(new Error("offline"));
    await done;
    expect(await t.title(id)).toBe("Agent title");
  });

  it("keeps the provisional title when every model fails", async () => {
    const t = setup({ generateCompletion: async () => Promise.reject(new Error("offline")) });
    const id = await t.start();
    await t.service.generateForFirstMessage(id);
    expect(await t.title(id)).toBe(provisionalTitle(FIRST_MESSAGE));
  });

  it("titles an attachment-only message from the file names", async () => {
    const t = setup();
    const session = await t.repo.create({ agentId: "argos", message: "", ...CHAT }, -1);
    await t.say(session.id, "", [{ name: "invoice-march.pdf" }]);
    await t.service.generateForFirstMessage(session.id);
    expect(JSON.stringify(t.generateCompletion.mock.calls[0])).toContain("invoice-march.pdf");
    expect(await t.title(session.id)).toBe("Google Login Redirect");
  });
});

describe("sanitizeGeneratedTitle", () => {
  it.each([
    ['"Fix Login Redirect."', "Fix Login Redirect"],
    ["Title: **Fix Login**", "Fix Login"],
    ["<think>hmm\nok</think>\n\n# Arreglar el inicio de sesión", "Arreglar el inicio de sesión"],
    ["<think>ran out of tokens", ""],
    ["New chat", ""],
    ["  ", ""],
    ["I can help with that. ".repeat(10), ""],
  ])("cleans %j", (raw, expected) => {
    expect(sanitizeGeneratedTitle(raw)).toBe(expected);
  });
});

describe("turn router", () => {
  it("reports started turns only, for plain and prepared sends", async () => {
    const coordinator = new TurnCoordinator({ sessionRepository: {}, eventPublisher: { publish: vi.fn() } });
    const onTurnStarted = vi.fn();
    const sendMessage = vi.fn(async () => ({ requestId: "r", messageId: "m" }));
    const router = createTurnRouter({
      driverFor: async () => unsafeCoerce<RouterDriver>({ port: { sendMessage }, capabilities: { compact: true } }),
      coordinator,
      onTurnStarted,
    });
    await router.sendMessage("s1", "hi");
    await router.sendPrepared("s2", async () => "again");
    sendMessage.mockRejectedValueOnce(new Error("busy"));
    await expect(router.sendMessage("s3", "hi")).rejects.toThrow("busy");
    expect(onTurnStarted.mock.calls).toEqual([["s1"], ["s2"]]);
  });
});
