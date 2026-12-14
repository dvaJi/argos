import { WebSocket } from "nitro-networking";
import type { StreamDelta } from "./streamDeltas";
import { STREAM_DELTA, STREAM_UPDATED, StreamDeltaReassembler, withDeltaOptIn } from "./streamDeltas";
import { INITIAL_CONNECTION } from "./connection";
import type { ConnectionInfo, ConnectionStatus } from "./connection";
import { ArgosError } from "./errors";
import { SocketRequests } from "./socketRequests";

// Thin client for a remote Argos daemon.
//   - Routes:  POST /api/v1/route with the bearer session token.
//   - Events:  WebSocket /api/v1/events. NitroUI sockets cannot send headers, so the
//              app trades its token for a single-use ticket first (POST /api/v1/events/ticket).

const REQUEST_TIMEOUT_MS = 20_000;

export { ArgosError } from "./errors";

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
    if (controller.signal.aborted) {
      throw new ArgosError("request_timeout", "The server took too long to answer.");
    }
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
export type { ConnectionInfo, ConnectionStatus } from "./connection";

/** Server health from `GET /health`, with the round trip it took. */
export type ServerHealth = { version: string; uptimeMs: number; latencyMs: number };

// While online the app pings the socket; a socket that stays silent past the deadline is
// dead (half-open after a network switch, or killed while the app was in the background)
// and is replaced. The ping is a cheap route; any message from the server counts as alive.
const HEARTBEAT_INTERVAL_MS = 20_000;
const HEARTBEAT_DEADLINE_MS = 45_000;
const HEARTBEAT_ROUTE = "device.getAppVersion";
const MAX_RETRY_DELAY_MS = 15_000;

export class ArgosClient {
  private socket: WebSocket | null = null;
  private eventListeners = new Set<EventListener>();
  private statusListeners = new Set<StatusListener>();
  private infoListeners = new Set<() => void>();
  private subscribedEvents: Array<string> = [];
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastMessageAt = 0;
  private heartbeatId = 0;
  private closed = false;
  private info: ConnectionInfo = INITIAL_CONNECTION;
  private readonly socketRequests = new SocketRequests();
  /** Rebuilds stream snapshots from deltas, so listeners still get `chat.stream.updated`. */
  private readonly streamDeltas = new StreamDeltaReassembler(
    async (messageId, afterSeq) =>
      (await this.route<{ events: Array<StreamDelta> }>("chat.stream.resume", { messageId, afterSeq })).events,
    (snapshot) => this.emitEvent(STREAM_UPDATED, snapshot),
  );

  constructor(
    readonly origin: string,
    private readonly token: string,
  ) {}

  get status(): ConnectionStatus {
    return this.info.status;
  }

  /**
   * `slowMs`: the limit for a route that does slow work before it answers (an install, starting
   * a server). It goes over the event socket, like the desktop's calls: the server can drop
   * an HTTP request that stays silent for 10 seconds while the work carries on.
   */
  async route<T = any>(name: string, input: unknown = {}, slowMs?: number): Promise<T> {
    const { socket } = this;
    if (slowMs && socket && this.info.status === "online") {
      return this.socketRequests.request<T>(name, input, slowMs, (message) => socket.send(JSON.stringify(message)));
    }
    let response: { status: number; body: any };
    try {
      response = await requestJson(`${this.origin}/api/v1/route`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` },
        body: JSON.stringify({ route: name, input }),
      });
    } catch (error) {
      this.update({
        lastRequestFailedAt: Date.now(),
        lastRequestError: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    const { status, body } = response;
    if (status === 401) {
      this.setStatus("revoked");
      throw new ArgosError("session_revoked", "This device was signed out of the server. Pair it again.");
    }
    this.update({ lastRequestOkAt: Date.now() });
    // The server answers, so a socket waiting out a long backoff can try again now.
    if (this.info.status === "offline" && this.info.nextRetryAt !== null && this.info.nextRetryAt - Date.now() > 2000) {
      this.reconnectNow({ keepAttempts: true });
    }
    const envelope = body as Envelope | null;
    if (!envelope?.ok) {
      throw new ArgosError(envelope?.error?.code ?? "route_failed", envelope?.error?.message ?? `${name} failed`);
    }
    return envelope.output as T;
  }

  /** Round trip to the server's health endpoint. Throws an ArgosError when it can't be reached. */
  async health(): Promise<ServerHealth> {
    const startedAt = Date.now();
    const { status, body } = await requestJson(`${this.origin}/health`, { method: "GET" });
    const latencyMs = Date.now() - startedAt;
    if (status !== 200 || body?.status !== "ok") {
      throw new ArgosError("server_starting", "The server is starting up. Try again in a moment.");
    }
    return { version: String(body.version ?? ""), uptimeMs: Number(body.uptime ?? 0), latencyMs };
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
  readonly getStatus = (): ConnectionStatus => this.info.status;

  /** `useSyncExternalStore`-shaped accessors for the full connection state. */
  readonly subscribeInfo = (onChange: () => void): (() => void) => {
    this.infoListeners.add(onChange);
    return () => this.infoListeners.delete(onChange);
  };
  readonly getInfo = (): ConnectionInfo => this.info;

  /** Open the event socket and keep it open (with backoff) until close(). */
  connect(events: Array<string>): void {
    this.subscribedEvents = events;
    this.closed = false;
    void this.openSocket();
  }

  /**
   * Adds events to the live subscription, for a screen that needs them only while open (a
   * terminal's output). Kept across reconnects; returns the matching unsubscribe.
   */
  subscribe(events: Array<string>): () => void {
    const subscribed = new Set(this.subscribedEvents);
    const added = events.filter((event) => !subscribed.has(event));
    if (added.length === 0) {
      return () => {};
    }
    this.subscribedEvents = [...this.subscribedEvents, ...added];
    this.sendToSocket({ type: "subscribe", events: added });
    const addedSet = new Set(added);
    return () => {
      this.subscribedEvents = this.subscribedEvents.filter((event) => !addedSet.has(event));
      this.sendToSocket({ type: "unsubscribe", events: added });
    };
  }

  private sendToSocket(message: unknown): void {
    // A socket still opening sends the whole list once it opens.
    if (this.socket) {
      this.socket.send(JSON.stringify(message)).catch((error: unknown) => console.error("[background]", error));
    }
  }

  /**
   * Drops any waiting backoff and reconnects the live connection now. No-op while online or signed out.
   * `keepAttempts` keeps the backoff growing, for automatic retries that may repeat.
   */
  reconnectNow({ keepAttempts = false }: { keepAttempts?: boolean } = {}): void {
    if (this.closed || this.info.status === "online" || this.info.status === "revoked") {
      return;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.dropSocket();
    this.update({ attempt: keepAttempts ? this.info.attempt : 0, nextRetryAt: null });
    void this.openSocket();
  }

  close(): void {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }
    this.dropSocket();
    this.update({ nextRetryAt: null, connectedAt: null });
    this.setStatus("offline");
  }

  private emitEvent(name: string, payload: unknown): void {
    for (const listener of this.eventListeners) {
      listener(name, payload);
    }
  }

  private update(patch: Partial<ConnectionInfo>) {
    this.info = { ...this.info, ...patch };
    for (const listener of this.infoListeners) {
      listener();
    }
  }

  private setStatus(status: ConnectionStatus) {
    if (this.info.status === status) {
      return;
    }
    const now = Date.now();
    this.update({
      status,
      connectedAt: status === "online" ? now : null,
      lastOnlineAt: status === "online" || this.info.status === "online" ? now : this.info.lastOnlineAt,
    });
    for (const listener of this.statusListeners) {
      listener(status);
    }
  }

  /** Closes the current socket without triggering a reconnect from its close listener. */
  private dropSocket() {
    this.stopHeartbeat();
    const socket = this.socket;
    this.socket = null;
    this.socketRequests.failAll();
    socket?.close();
  }

  private async openSocket(): Promise<void> {
    if (this.closed || this.socket) {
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
        throw new ArgosError(
          "ticket_failed",
          body?.error?.message ?? `The server refused live updates (HTTP ${status}).`,
        );
      }
      ticket = body.ticket;
    } catch (error) {
      this.scheduleReconnect(error instanceof Error ? error.message : String(error));
      return;
    }
    if (this.closed || this.socket) {
      return;
    }

    const socketUrl = `${this.origin.replace(/^http/, "ws")}/api/v1/events?ticket=${encodeURIComponent(ticket)}`;
    let socket: WebSocket;
    try {
      socket = new WebSocket(socketUrl);
    } catch (error) {
      this.scheduleReconnect(error instanceof Error ? error.message : String(error));
      return;
    }
    this.socket = socket;
    let failure: string | null = null;
    socket.addOnMessageReceivedListener((data) => {
      if (this.socket !== socket || typeof data !== "string") {
        return;
      }
      this.lastMessageAt = Date.now();
      let message: any;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      if (message.type === "welcome") {
        this.update({
          attempt: 0,
          nextRetryAt: null,
          lastError: null,
          serverVersion: typeof message.serverVersion === "string" ? message.serverVersion : this.info.serverVersion,
          features: Array.isArray(message.features)
            ? message.features.filter((feature: unknown): feature is string => typeof feature === "string")
            : [],
        });
        this.setStatus("online");
        this.startHeartbeat(socket);
      } else if (message.type === "route:response") {
        this.socketRequests.handle(message);
      } else if (message.type === "event" && typeof message.name === "string") {
        if (message.name === STREAM_DELTA) {
          this.streamDeltas.handle(message.payload as StreamDelta);
          return;
        }
        this.emitEvent(message.name, message.payload);
        if (message.name === "chat.stream.completed" || message.name === "chat.stream.failed") {
          const messageId = (message.payload as { messageId?: unknown } | null)?.messageId;
          if (typeof messageId === "string") {
            this.streamDeltas.end(messageId);
          }
        }
      }
    });
    socket.addOnOpenedListener(() => {
      // A new socket starts with no known stream order; the next delta resyncs.
      this.streamDeltas.clear();
      socket
        .send(JSON.stringify({ type: "subscribe", events: withDeltaOptIn(this.subscribedEvents) }))
        .catch((error: unknown) => console.error("[background]", error));
    });
    socket.addOnErrorListener((error) => {
      failure = error.message || "The live connection failed.";
    });
    socket.addOnClosedListener(() => {
      if (this.socket !== socket) {
        return;
      }
      this.socket = null;
      this.socketRequests.failAll();
      this.stopHeartbeat();
      if (this.info.status !== "revoked") {
        this.scheduleReconnect(failure ?? "The server closed the live connection.");
      }
    });
  }

  private startHeartbeat(socket: WebSocket) {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.socket !== socket) {
        this.stopHeartbeat();
        return;
      }
      // Timers pause in the background, so this also catches a socket that died meanwhile.
      if (Date.now() - this.lastMessageAt > HEARTBEAT_DEADLINE_MS) {
        this.dropSocket();
        this.scheduleReconnect("The live connection stopped responding.", 0);
        return;
      }
      this.heartbeatId += 1;
      socket
        .send(
          JSON.stringify({ type: "route", requestId: `ping-${this.heartbeatId}`, route: HEARTBEAT_ROUTE, input: {} }),
        )
        .catch((error: unknown) => {
          // The socket is closing; its close listener reconnects.
          console.warn("[connection] heartbeat send failed", error);
        });
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(reason: string, delayOverride?: number) {
    if (this.closed) {
      return;
    }
    const delay = delayOverride ?? Math.min(1000 * 2 ** this.info.attempt, MAX_RETRY_DELAY_MS);
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }
    this.update({ attempt: this.info.attempt + 1, nextRetryAt: Date.now() + delay, lastError: reason });
    this.setStatus("offline");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.update({ nextRetryAt: null });
      void this.openSocket();
    }, delay);
  }
}
