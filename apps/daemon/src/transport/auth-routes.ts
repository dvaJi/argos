import type { AuthContext } from "@argos/shared-contracts/auth";
import type { SessionAuthRepository, SessionDevice } from "../host/session-auth-repository";
import { formatRemoteMachinePairingCode } from "@argos/shared/remoteMachinePairing";
import type { EventTicketStore } from "./event-tickets";

const SESSION_COOKIE_NAME = "argos_session";
const SESSION_MAX_AGE = 30 * 24 * 60 * 60;

const PAIR_FAILURE_WINDOW_MS = 5 * 60_000;
const PAIR_MAX_FAILURES = 10;

/**
 * Per-peer throttle for failed pairing attempts. `/api/v1/pair` is reachable
 * without credentials and short codes are guessable in principle, so repeated
 * misses from one address lock that address out for a while.
 */
export class PairAttemptThrottle {
  private failures = new Map<string, { count: number; firstAt: number }>();

  constructor(
    private readonly maxFailures = PAIR_MAX_FAILURES,
    private readonly windowMs = PAIR_FAILURE_WINDOW_MS,
  ) {}

  isBlocked(peer: string): boolean {
    const entry = this.failures.get(peer);
    if (!entry) {
      return false;
    }
    if (Date.now() - entry.firstAt > this.windowMs) {
      this.failures.delete(peer);
      return false;
    }
    return entry.count >= this.maxFailures;
  }

  recordFailure(peer: string): void {
    const now = Date.now();
    const entry = this.failures.get(peer);
    if (!entry || now - entry.firstAt > this.windowMs) {
      this.failures.set(peer, { count: 1, firstAt: now });
    } else {
      entry.count += 1;
    }
  }

  clear(peer: string): void {
    this.failures.delete(peer);
  }
}

type PairServerInfo = {
  environmentId: string;
  version: string;
  name: string;
};

export type HandlePairOptions = {
  /** Socket peer address; keys the failed-attempt throttle. */
  peerAddress?: string | null;
  throttle?: PairAttemptThrottle;
  /** Identity echoed back so a new client can show which machine it joined. */
  server?: PairServerInfo;
};

function readDevice(value: unknown): SessionDevice {
  if (!value || typeof value !== "object") {
    return {};
  }
  const device = value as Record<string, unknown>;
  return {
    name: typeof device.name === "string" ? device.name : undefined,
    platform: typeof device.platform === "string" ? device.platform : undefined,
    clientKind: typeof device.clientKind === "string" ? device.clientKind : undefined,
  };
}

/**
 * POST /api/v1/pair — bootstrap class endpoint.
 * Accepts a one-time pairing token (or its short code) and creates a session.
 * Body: { token?: string, code?: string, kind?: "browser" | "bearer", device?: { name, platform, clientKind } }
 */
export async function handlePair(
  request: Request,
  repo: SessionAuthRepository,
  options: HandlePairOptions = {},
): Promise<Response> {
  const peer = options.peerAddress ?? "unknown";
  if (options.throttle?.isBlocked(peer)) {
    return Response.json(
      {
        ok: false,
        error: { code: "rate_limited", message: "Too many failed pairing attempts. Wait a few minutes and try again." },
      },
      { status: 429 },
    );
  }

  let body: { token?: string; code?: string; kind?: string; device?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { ok: false, error: { code: "invalid_json", message: "Request body must be valid JSON" } },
      { status: 400 },
    );
  }

  const credential =
    typeof body.token === "string" && body.token ? body.token : typeof body.code === "string" ? body.code : "";
  if (!credential) {
    return Response.json({ ok: false, error: { code: "invalid_request", message: "Missing token" } }, { status: 400 });
  }

  const pairingToken = repo.consumePairingTokenWithStatus(credential);
  if (pairingToken !== "accepted") {
    options.throttle?.recordFailure(peer);
    const error =
      pairingToken === "expired"
        ? { code: "pairing_expired", message: "This pairing link has expired. Generate a new one on the server." }
        : pairingToken === "consumed"
          ? {
              code: "pairing_consumed",
              message: "This pairing link has already been used. Generate a new one on the server.",
            }
          : { code: "pairing_invalid", message: "This pairing link is invalid." };
    return Response.json({ ok: false, error }, { status: 401 });
  }

  options.throttle?.clear(peer);
  const kind = body.kind === "browser" ? "browser" : "bearer";
  const label = request.headers.get("user-agent")?.slice(0, 100) || "";
  const session = repo.createSession(kind, label, readDevice(body.device));
  const server = options.server ? { server: options.server } : {};

  if (kind === "browser") {
    return Response.json(
      { ok: true, sessionId: session.sessionId, ...server },
      {
        headers: {
          "Set-Cookie": `${SESSION_COOKIE_NAME}=${session.secret}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE}`,
        },
      },
    );
  }

  return Response.json({ ok: true, sessionId: session.sessionId, sessionToken: session.secret, ...server });
}

/**
 * GET /api/v1/sessions — authenticated class endpoint.
 * Lists active (non-revoked, non-expired) sessions.
 */
export function handleListSessions(repo: SessionAuthRepository): Response {
  const sessions = repo.listSessions();
  return Response.json({ ok: true, sessions });
}

/**
 * DELETE /api/v1/sessions/:id — authenticated class endpoint.
 * Revokes a session by id.
 */
export function handleRevokeSession(repo: SessionAuthRepository, sessionId: string): Response {
  const revoked = repo.revokeSession(sessionId);
  if (!revoked) {
    return Response.json(
      { ok: false, error: { code: "not_found", message: "Session not found or already revoked" } },
      { status: 404 },
    );
  }
  return Response.json({ ok: true });
}

/**
 * POST /api/v1/pair/token — gated by authorize() (loopback trusted;
 * non-loopback requires bootstrap/session).
 * Issues a one-time pairing token and returns a pairing URL.
 * Used by the desktop settings UI to generate browser access links.
 */
export function handleIssuePairingToken(
  repo: SessionAuthRepository,
  origin: string,
  reachableOrigins: Array<string> = [],
  issuedBy = "desktop",
): Response {
  const pairing = repo.issuePairingToken(issuedBy);
  const pairingUrl = `${origin}/pair?token=${pairing.token}`;
  return Response.json({
    ok: true,
    pairingUrl,
    pairingCode: formatRemoteMachinePairingCode(pairingUrl),
    /** Short code; redeem with `POST /api/v1/pair { code }` against any reachable origin. */
    shortCode: pairing.code,
    /** Addresses other devices can dial (LAN/overlay); empty when bound to loopback. */
    reachableOrigins,
    expiresAt: pairing.expiresAt,
  });
}

/**
 * POST /api/v1/events/ticket — authenticated class endpoint.
 * Issues a single-use ticket for clients that cannot authenticate the events
 * WebSocket with a header or subprotocol.
 */
export function handleIssueEventTicket(tickets: EventTicketStore, context: AuthContext): Response {
  return Response.json({ ok: true, ...tickets.issue(context) });
}
