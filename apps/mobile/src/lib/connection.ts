// Connection state of a paired server, and how the app describes it.
// Two channels can fail on their own: requests (HTTP routes) and live updates (the event
// socket). The socket being down while requests still work is common on phones (network
// switch, app sent to the background), so it reads as "live updates paused", not "offline".

export type ConnectionStatus = "connecting" | "online" | "offline" | "revoked";

export type ConnectionInfo = {
  status: ConnectionStatus;
  /** Reconnect attempts since the socket was last online. */
  attempt: number;
  /** When the next automatic reconnect runs (epoch ms); null when none is scheduled. */
  nextRetryAt: number | null;
  /** Why the live connection last failed or closed. */
  lastError: string | null;
  /** When the current live connection came online; null while it is down. */
  connectedAt: number | null;
  /** When live updates last worked. */
  lastOnlineAt: number | null;
  /** Last request that reached the server, and the last one that couldn't. */
  lastRequestOkAt: number | null;
  lastRequestFailedAt: number | null;
  lastRequestError: string | null;
  /** From the socket's welcome message. */
  serverVersion: string | null;
  /** Optional server capabilities from the welcome message (e.g. `commandReceipts`). */
  features: Array<string>;
};

export const INITIAL_CONNECTION: ConnectionInfo = {
  status: "offline",
  attempt: 0,
  nextRetryAt: null,
  lastError: null,
  connectedAt: null,
  lastOnlineAt: null,
  lastRequestOkAt: null,
  lastRequestFailedAt: null,
  lastRequestError: null,
  serverVersion: null,
  features: [],
};

export type ConnectionTone = "ok" | "degraded" | "down";

export type ConnectionSummary = {
  tone: ConnectionTone;
  /** Short label for status lines: "Connected", "Live updates paused", … */
  label: string;
  /** One sentence with what is happening and what the app is doing about it. */
  detail: string;
};

/** Whether requests are getting through: the last one that settled succeeded. */
export function serverReachable(info: ConnectionInfo): boolean {
  if (info.lastRequestOkAt === null) {
    return false;
  }
  return info.lastRequestFailedAt === null || info.lastRequestOkAt > info.lastRequestFailedAt;
}

function retryText(info: ConnectionInfo, now: number): string {
  if (info.nextRetryAt === null) {
    return "Reconnecting…";
  }
  const seconds = Math.max(0, Math.ceil((info.nextRetryAt - now) / 1000));
  const attempt = info.attempt > 1 ? ` (attempt ${info.attempt})` : "";
  return seconds === 0 ? `Reconnecting…${attempt}` : `Retrying in ${seconds}s${attempt}.`;
}

export function describeConnection(info: ConnectionInfo, now: number): ConnectionSummary {
  switch (info.status) {
    case "online":
      return { tone: "ok", label: "Connected", detail: "Requests and live updates are working." };
    case "revoked":
      return {
        tone: "down",
        label: "Signed out",
        detail: "This phone was removed from the server. Pair it again.",
      };
    case "connecting":
      return serverReachable(info)
        ? { tone: "degraded", label: "Reconnecting live updates…", detail: "The server is reachable." }
        : { tone: "degraded", label: "Connecting…", detail: "Reaching the server." };
    case "offline":
      return serverReachable(info)
        ? {
            tone: "degraded",
            label: "Live updates paused",
            detail: `The server is reachable, but new messages won't appear on their own. ${retryText(info, now)}`,
          }
        : {
            tone: "down",
            label: "Can't reach server",
            detail: `${info.lastRequestError ?? info.lastError ?? "No connection to the server."} ${retryText(info, now)}`,
          };
  }
}

/** "just now", "42s ago", "5m ago", "3h ago", "2d ago". */
export function ago(timestamp: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 5) {
    return "just now";
  }
  if (seconds < 60) {
    return `${seconds}s ago`;
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

/** "45s", "12m", "3h 5m", "2d 4h". */
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}
