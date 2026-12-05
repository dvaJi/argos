import { randomBytes } from "node:crypto";
import type { AuthContext } from "@argos/shared-contracts/auth";

const EVENT_TICKET_TTL_MS = 30_000;

type TicketEntry = { context: AuthContext; expiresAt: number };

/**
 * Single-use, short-lived tickets for opening the events WebSocket.
 *
 * Some WebSocket clients (NitroUI's native socket, for one) can set neither an
 * Authorization header nor a subprotocol. Such a client first calls
 * `POST /api/v1/events/ticket` with its bearer session over HTTP, then
 * connects to `/api/v1/events?ticket=…`. The ticket carries the caller's auth
 * context (including its `sessionId`) so revoking the session still closes the
 * socket. A ticket in a URL can end up in logs, which is why it expires in
 * seconds and works once.
 */
export class EventTicketStore {
  private tickets = new Map<string, TicketEntry>();

  constructor(private readonly ttlMs = EVENT_TICKET_TTL_MS) {}

  issue(context: AuthContext): { ticket: string; expiresAt: number } {
    this.prune();
    const ticket = randomBytes(24).toString("hex");
    const expiresAt = Date.now() + this.ttlMs;
    this.tickets.set(ticket, { context, expiresAt });
    return { ticket, expiresAt };
  }

  /** Returns the ticket's auth context once; a second use, or an expired ticket, returns null. */
  consume(ticket: string): AuthContext | null {
    const entry = this.tickets.get(ticket);
    if (!entry) {
      return null;
    }
    this.tickets.delete(ticket);
    return entry.expiresAt >= Date.now() ? entry.context : null;
  }

  private prune(): void {
    const now = Date.now();
    for (const [ticket, entry] of this.tickets) {
      if (entry.expiresAt < now) {
        this.tickets.delete(ticket);
      }
    }
  }
}
