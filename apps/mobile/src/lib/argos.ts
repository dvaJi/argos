import { WebSocket } from "nitro-networking";

// Thin client for a remote Argos daemon.
//   - Routes:  POST /api/v1/route with the bearer session token.
//   - Events:  WebSocket /api/v1/events. NitroUI sockets cannot send headers, so the
//              app trades its token for a single-use ticket first (POST /api/v1/events/ticket).

const REQUEST_TIMEOUT_MS = 20_000;

export class ArgosError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type ServerInfo = { environmentId: string; version: string; name: string };
export type PairResult = { sessionId: string; sessionToken: string; server: ServerInfo };
export type DeviceInfo = { name: string; platform: string; clientKind: "mobile" };

type Envelope = { ok: boolean; output?: unknown; error?: { code?: string; message?: string } };

type RequestOptions = { method: "GET" | "POST" | "DELETE"; headers?: Record<string, string>; body?: string };

async function requestJson(url: string, init: RequestOptions): Promise<{ status: number; body: any }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let body: any = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { status: response.status, body };
  } catch {
    throw new ArgosError(
      "endpoint_unreachable",
      "Can't reach that server. Check the address, and that your phone is on the same network or tailnet.",
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Redeem a pairing code or token for a long-lived, revocable device session. */
export async function pair(origin: string, credential: string, device: DeviceInfo): Promise<PairResult> {
  const { status, body } = await requestJson(`${origin}/api/v1/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: credential, kind: "bearer", device }),
  });
  if (status === 200 && body?.ok && body.sessionToken) {
    return {
      sessionId: body.sessionId,
      sessionToken: body.sessionToken,
      server: body.server ?? { environmentId: "", version: "", name: new URL(origin).hostname },
    };
  }
  const code: string = body?.error?.code ?? "pairing_failed";
  const messages: Record<string, string> = {
    pairing_invalid: "That code didn't match. Check it, or run argos-daemon pair for a new one.",
    pairing_expired: "That code expired. Run argos-daemon pair on your server for a new one.",
    pairing_consumed: "That code was already used. Run argos-daemon pair for a new one.",
    rate_limited: "Too many attempts. Wait a few minutes and try again.",
  };
  throw new ArgosError(code, messages[code] ?? body?.error?.message ?? `Pairing failed (HTTP ${status}).`);
}

type EventListener = (name: string, payload: any) => void;
type StatusListener = (status: ConnectionStatus) => void;
export type ConnectionStatus = "connecting" | "online" | "offline" | "revoked";

export class ArgosClient {
  private socket: WebSocket | null = null;
  private eventListeners = new Set<EventListener>();
  private statusListeners = new Set<StatusListener>();
  private subscribedEvents: Array<string> = [];
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private closed = false;
  status: ConnectionStatus = "offline";

  constructor(
    readonly origin: string,
    private readonly token: string,
  ) {}

  async route<T = any>(name: string, input: unknown = {}): Promise<T> {
    const { status, body } = await requestJson(`${this.origin}/api/v1/route`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ route: name, input }),
    });
    if (status === 401) {
      this.setStatus("revoked");
      throw new ArgosError("session_revoked", "This device was signed out of the server. Pair it again.");
    }
    const envelope = body as Envelope | null;
    if (!envelope?.ok) {
      throw new ArgosError(envelope?.error?.code ?? "route_failed", envelope?.error?.message ?? `${name} failed`);
    }
    return envelope.output as T;
  }

  onEvent(listener: EventListener): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /** Calls `listener` on every later status change (not with the current one; read `status`). */
  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /** `useSyncExternalStore`-shaped accessors for the connection status. */
  readonly subscribeStatus = (onChange: () => void): (() => void) => this.onStatus(onChange);
  readonly getStatus = (): ConnectionStatus => this.status;

  /** Open the event socket and keep it open (with backoff) until close(). */
  connect(events: Array<string>): void {
    this.subscribedEvents = events;
    this.closed = false;
    void this.openSocket();
  }

  close(): void {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }
    this.socket?.close();
    this.socket = null;
    this.setStatus("offline");
  }

  private setStatus(status: ConnectionStatus) {
    if (this.status === status) {
      return;
    }
    this.status = status;
    for (const listener of this.statusListeners) {
      listener(status);
    }
  }

  private async openSocket(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.setStatus("connecting");
    let ticket: string;
    try {
      const { status, body } = await requestJson(`${this.origin}/api/v1/events/ticket`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}` },
      });
      if (status === 401) {
        this.setStatus("revoked");
        return;
      }
      if (!body?.ok || !body.ticket) {
        throw new Error("ticket");
      }
      ticket = body.ticket;
    } catch {
      this.scheduleReconnect();
      return;
    }
    if (this.closed) {
      return;
    }

    const socketUrl = `${this.origin.replace(/^http/, "ws")}/api/v1/events?ticket=${encodeURIComponent(ticket)}`;
    const socket = new WebSocket(socketUrl);
    this.socket = socket;
    socket.addOnMessageReceivedListener((data) => {
      if (typeof data !== "string") {
        return;
      }
      let message: any;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      if (message.type === "welcome") {
        this.reconnectAttempt = 0;
        this.setStatus("online");
      } else if (message.type === "event" && typeof message.name === "string") {
        for (const listener of this.eventListeners) {
          listener(message.name, message.payload);
        }
      }
    });
    socket.addOnOpenedListener(() => {
      socket
        .send(JSON.stringify({ type: "subscribe", events: this.subscribedEvents }))
        .catch((error: unknown) => console.error("[background]", error));
    });
    socket.addOnClosedListener(() => {
      if (this.socket !== socket) {
        return;
      }
      this.socket = null;
      if (this.status !== "revoked") {
        this.scheduleReconnect();
      }
    });
  }

  private scheduleReconnect() {
    if (this.closed) {
      return;
    }
    this.setStatus("offline");
    const delay = Math.min(1000 * 2 ** this.reconnectAttempt, 15_000);
    this.reconnectAttempt += 1;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }
    this.reconnectTimer = setTimeout(() => void this.openSocket(), delay);
  }
}
