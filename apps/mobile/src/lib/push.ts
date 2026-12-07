// Push notifications through ntfy, set up on the daemon (`push.*` routes). The daemon posts to a
// topic; the ntfy app on this phone subscribes to it and shows the alerts, even when Argos is
// closed. Tapping one opens the chat through an argos:// link.
import type { ArgosClient } from "./argos";

export type PushEvents = { needsYou: boolean; finished: boolean; failed: boolean; scheduled: boolean };

export type PushSettings = {
  enabled: boolean;
  server: string;
  topic: string;
  hasToken: boolean;
  events: PushEvents;
};

export type PushPatch = Partial<Omit<PushSettings, "hasToken" | "events">> & {
  token?: string | null;
  events?: Partial<PushEvents>;
};

export const PUSH_EVENTS: Array<{ key: keyof PushEvents; label: string; detail: string }> = [
  { key: "needsYou", label: "Needs you", detail: "An agent asks for permission, a question or a form." },
  { key: "finished", label: "Finished", detail: "A turn ends while the chat isn't open on your computer." },
  { key: "failed", label: "Failed", detail: "A turn stops with an error." },
  { key: "scheduled", label: "Scheduled tasks", detail: "A scheduled task sends a notification." },
];

export const NTFY_PLAY_STORE = "https://play.google.com/store/apps/details?id=io.heckel.ntfy";

export async function fetchPushSettings(client: ArgosClient): Promise<PushSettings> {
  const { settings } = await client.route<{ settings: PushSettings }>("push.getSettings", {});
  return settings;
}

export async function updatePushSettings(client: ArgosClient, patch: PushPatch): Promise<PushSettings> {
  const { settings } = await client.route<{ settings: PushSettings }>("push.setSettings", patch);
  return settings;
}

export async function sendTestPush(client: ArgosClient): Promise<{ sent: boolean; error: string | null }> {
  return client.route("push.sendTest", {});
}

/** The ntfy app's subscribe link (`ntfy://host/topic`, plus `secure=false` for plain http servers). */
export function ntfySubscribeUrl(server: string, topic: string): string {
  const match = /^(https?):\/\/([^/]+)(\/.*)?$/i.exec(server.trim());
  if (!match) {
    return `ntfy://ntfy.sh/${topic}`;
  }
  const [, scheme, host, path = ""] = match;
  const base = `ntfy://${host}${path.replace(/\/+$/, "")}/${topic}`;
  return scheme?.toLowerCase() === "http" ? `${base}?secure=false` : base;
}

/** The topic's web address, to share or open in a browser. */
export function topicUrl(server: string, topic: string): string {
  return `${server.trim().replace(/\/+$/, "")}/${topic}`;
}

/** The chat an `argos://chat/<id>` link opens, or null for other links. */
export function chatFromLink(url: string): string | null {
  const match = /^argos:\/\/chat\/([^/?#]+)/.exec(url.trim());
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}
