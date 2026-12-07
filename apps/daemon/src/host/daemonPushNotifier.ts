import { randomBytes } from "node:crypto";
import type { IEventPublisher } from "@argos/backend-core";
import type { PushSettings, PushSettingsPatch, PushSettingsView } from "@argos/shared-contracts/routes/push.routes";
import { logger } from "../logging";

/**
 * Push notifications through ntfy. Watches the daemon's own events and publishes to the
 * configured topic when a chat needs the user (a pending permission, question or form), when
 * a turn finishes unseen or fails, and when a scheduled task's notify action runs. Devices get
 * them through the ntfy app, so alerts arrive even when Argos mobile is closed.
 * See docs/features/mobile-push-ntfy.
 */

const SETTINGS_KEY = "pushNotifications";
const DEFAULT_SERVER = "https://ntfy.sh";
const REQUEST_TIMEOUT_MS = 10_000;
/** Prompts already pushed, per tool call; capped so a long-running daemon doesn't grow it forever. */
const MAX_REMEMBERED_PROMPTS = 500;

const INTERACTION_LABELS: Record<string, string> = {
  tool_call_permission: "wants permission",
  question_request: "has a question",
  elicitation_request: "needs your input",
};

type SettingsStore = {
  getSetting<T>(key: string): T | undefined;
  setSetting<T>(key: string, value: T): void;
};

type SessionLookup = {
  get(sessionId: string): Promise<{ title?: string; sessionKind?: string; isDraft?: boolean } | null | undefined>;
};

type StreamBlock = {
  type?: string;
  action_type?: string;
  status?: string;
  tool_call?: { id?: string; name?: string };
  extra?: Record<string, unknown>;
};

export type PushMessage = {
  title: string;
  message: string;
  tags: Array<string>;
  priority: 1 | 2 | 3 | 4 | 5;
  /** Opens Argos mobile on this chat when the notification is tapped. */
  sessionId: string | null;
};

export function defaultPushSettings(): PushSettings {
  return {
    enabled: false,
    server: DEFAULT_SERVER,
    // 128 bits of randomness: the topic name is the only secret on a public server.
    topic: `argos-${randomBytes(16).toString("hex")}`,
    token: null,
    events: { needsYou: true, finished: true, failed: true, scheduled: true },
  };
}

export function toSettingsView(settings: PushSettings): PushSettingsView {
  const { token, ...rest } = settings;
  return { ...rest, hasToken: Boolean(token) };
}

/** The pending prompt in a stream snapshot that hasn't been pushed yet, if any. */
export function findNewPrompt(
  blocks: Array<StreamBlock>,
  seen: Set<string>,
): { id: string; label: string; toolName: string } | null {
  for (const block of blocks) {
    const label = block.type === "action" && block.action_type ? INTERACTION_LABELS[block.action_type] : undefined;
    const pending = (block.status ?? "pending") === "pending" && block.extra?.needsUserAction !== false;
    const id =
      block.tool_call?.id ??
      (typeof block.extra?.elicitationRequestId === "string" ? block.extra.elicitationRequestId : null);
    if (label && pending && id && !seen.has(id)) {
      return { id, label, toolName: block.tool_call?.name ?? "" };
    }
  }
  return null;
}

/** ntfy's JSON publish body (UTF-8 safe, unlike headers). */
export function toNtfyBody(settings: Pick<PushSettings, "topic">, push: PushMessage): Record<string, unknown> {
  return {
    topic: settings.topic,
    title: push.title,
    message: push.message,
    tags: push.tags,
    priority: push.priority,
    ...(push.sessionId && { click: `argos://chat/${encodeURIComponent(push.sessionId)}` }),
  };
}

export class DaemonPushNotifier {
  private readonly offs: Array<() => void> = [];
  private readonly pushedPrompts = new Set<string>();

  constructor(
    private readonly deps: {
      settings: SettingsStore;
      eventPublisher: IEventPublisher;
      sessions: SessionLookup;
      fetch?: typeof fetch;
    },
  ) {}

  start(): void {
    const { eventPublisher } = this.deps;
    this.offs.push(
      eventPublisher.subscribe("chat.stream.updated", (payload) => void this.onStream(payload)),
      eventPublisher.subscribe("sessions.status.changed", (payload) => void this.onStatus(payload)),
      eventPublisher.subscribe("scheduledTasks.notification", (payload) => void this.onScheduled(payload)),
    );
  }

  stop(): void {
    for (const off of this.offs.splice(0)) {
      off();
    }
  }

  getSettings(): PushSettings {
    const stored = this.deps.settings.getSetting<Partial<PushSettings>>(SETTINGS_KEY);
    const defaults = defaultPushSettings();
    if (!stored?.topic) {
      // Persist the generated topic so it stays the same across restarts.
      this.deps.settings.setSetting(SETTINGS_KEY, defaults);
      return defaults;
    }
    return { ...defaults, ...stored, events: { ...defaults.events, ...stored.events } };
  }

  setSettings(patch: PushSettingsPatch): PushSettings {
    const current = this.getSettings();
    const next: PushSettings = {
      enabled: patch.enabled ?? current.enabled,
      server: (patch.server ?? current.server).replace(/\/+$/, ""),
      topic: patch.topic ?? current.topic,
      token: patch.token === undefined ? current.token : patch.token,
      events: { ...current.events, ...patch.events },
    };
    this.deps.settings.setSetting(SETTINGS_KEY, next);
    return next;
  }

  /** Sends a test notification even while pushes are off, so the setup can be checked first. */
  async sendTest(): Promise<{ sent: boolean; error: string | null }> {
    return this.send(this.getSettings(), {
      title: "Argos",
      message: "Notifications from Argos work on this device.",
      tags: ["white_check_mark"],
      priority: 3,
      sessionId: null,
    });
  }

  private async onStream(payload: unknown): Promise<void> {
    const event = payload as { sessionId?: string; blocks?: Array<StreamBlock> } | null;
    const settings = this.getSettings();
    if (!settings.enabled || !settings.events.needsYou || !event?.sessionId || !Array.isArray(event.blocks)) {
      return;
    }
    const prompt = findNewPrompt(event.blocks, this.pushedPrompts);
    if (!prompt) {
      return;
    }
    this.remember(prompt.id);
    const session = await this.chat(event.sessionId);
    if (!session) {
      return;
    }
    await this.send(settings, {
      title: `${session.title} ${prompt.label}`,
      message: prompt.toolName ? `${prompt.toolName} is waiting for you.` : "Open the chat to answer.",
      tags: ["bell"],
      priority: 4,
      sessionId: event.sessionId,
    });
  }

  private async onStatus(payload: unknown): Promise<void> {
    const event = payload as { sessionId?: string; status?: string; reason?: string } | null;
    const settings = this.getSettings();
    if (!settings.enabled || !event?.sessionId) {
      return;
    }
    // `done` means finished while nobody watched it on the desktop (`idle` when someone did).
    const finished = event.status === "done" && event.reason === "generation-completed" && settings.events.finished;
    const failed = event.status === "error" && event.reason !== "viewed" && settings.events.failed;
    if (!finished && !failed) {
      return;
    }
    const session = await this.chat(event.sessionId);
    if (!session) {
      return;
    }
    await this.send(settings, {
      title: session.title,
      message: finished
        ? "Finished. Open the chat to see the result."
        : event.reason === "auth-required"
          ? "The agent needs you to sign in again."
          : "The turn stopped with an error.",
      tags: [finished ? "white_check_mark" : "x"],
      priority: finished ? 3 : 4,
      sessionId: event.sessionId,
    });
  }

  private async onScheduled(payload: unknown): Promise<void> {
    const event = payload as { title?: string; body?: string } | null;
    const settings = this.getSettings();
    if (!settings.enabled || !settings.events.scheduled || !event) {
      return;
    }
    await this.send(settings, {
      title: event.title?.trim() || "Scheduled task",
      message: event.body?.trim() || "A scheduled task ran.",
      tags: ["alarm_clock"],
      priority: 3,
      sessionId: null,
    });
  }

  /** The chat's title, or null for chats that shouldn't notify (subagents, drafts, gone). */
  private async chat(sessionId: string): Promise<{ title: string } | null> {
    try {
      const session = await this.deps.sessions.get(sessionId);
      if (!session || session.sessionKind === "subagent" || session.isDraft) {
        return null;
      }
      return { title: session.title?.trim() || "A chat" };
    } catch (error) {
      logger.warn(`[push] couldn't read session ${sessionId.slice(0, 8)}: ${String(error)}`);
      return null;
    }
  }

  private remember(id: string): void {
    this.pushedPrompts.add(id);
    if (this.pushedPrompts.size > MAX_REMEMBERED_PROMPTS) {
      const oldest = this.pushedPrompts.values().next().value;
      if (oldest !== undefined) {
        this.pushedPrompts.delete(oldest);
      }
    }
  }

  private async send(settings: PushSettings, push: PushMessage): Promise<{ sent: boolean; error: string | null }> {
    const doFetch = this.deps.fetch ?? fetch;
    try {
      const response = await doFetch(`${settings.server.replace(/\/+$/, "")}/`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(settings.token && { Authorization: `Bearer ${settings.token}` }),
        },
        body: JSON.stringify(toNtfyBody(settings, push)),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        const error = `ntfy answered ${response.status} ${response.statusText}`.trim();
        logger.warn(`[push] ${error}`);
        return { sent: false, error };
      }
      return { sent: true, error: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`[push] send failed: ${message}`);
      return { sent: false, error: message };
    }
  }
}
