import { createHash, randomBytes } from "node:crypto";
import { logger } from "../logging";

type Db = {
  query<T = unknown>(
    sql: string,
  ): {
    get(...params: Array<unknown>): T | null | undefined;
    all(...params: Array<unknown>): Array<T>;
    run(...params: Array<unknown>): { changes: number };
  };
  exec(sql: string): void;
};

export type SessionKind = "browser" | "bearer";

/** Self-reported identity of the client that paired. Display-only; never trusted for authorization. */
export type SessionDevice = {
  name?: string;
  platform?: string;
  clientKind?: string;
};

export type SessionRecord = {
  id: string;
  kind: SessionKind;
  label: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  revoked: boolean;
  deviceName: string | null;
  devicePlatform: string | null;
  clientKind: string | null;
};

export type VerifiedSession = {
  sessionId: string;
  kind: "browser-session" | "bearer-session";
};

export type PairingTokenInfo = {
  token: string;
  /** Short human-typeable code (`XXXX-XXXX`) that redeems the same pairing as `token`. */
  code: string;
  expiresAt: number;
};

export type PairingTokenConsumption = "accepted" | "invalid" | "expired" | "consumed";

const PAIRING_TOKEN_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_SLIDING_THRESHOLD_MS = 60 * 60 * 1000;

function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

function generateSecret(): string {
  return randomBytes(32).toString("hex");
}

// Crockford base32 (no I, L, O, U) so codes survive being read aloud or typed on a phone.
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 8; // 40 bits; single-use, 5-minute TTL, and /api/v1/pair is throttled per peer.

function generatePairingCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let code = "";
  for (const byte of bytes) {
    code += CODE_ALPHABET[byte & 31];
  }
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/**
 * Normalize user input into a canonical short code, or null when the input is
 * not shaped like one. Accepts lowercase, spaces/dashes, and the usual
 * look-alikes (O→0, I/L→1).
 */
export function normalizePairingCode(input: string): string | null {
  const compact = input.toUpperCase().replaceAll(/[\s-]/g, "").replaceAll("O", "0").replaceAll(/[IL]/g, "1");
  if (compact.length !== CODE_LENGTH) {
    return null;
  }
  for (const char of compact) {
    if (!CODE_ALPHABET.includes(char)) {
      return null;
    }
  }
  return compact;
}

function trimDeviceField(value: unknown, max = 80): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim().slice(0, max);
  return trimmed || null;
}

export class SessionAuthRepository {
  constructor(private db: Db) {}

  issuePairingToken(issuedBy = "cli"): PairingTokenInfo {
    const token = generateSecret();
    const tokenHash = hashSecret(token);
    const code = generatePairingCode();
    const codeHash = hashSecret(normalizePairingCode(code)!);
    const now = Date.now();
    const expiresAt = now + PAIRING_TOKEN_TTL_MS;

    this.db
      .query(
        "INSERT INTO auth_pairing_tokens (token_hash, code_hash, created_at, expires_at, consumed_at, issued_by) VALUES (?, ?, ?, ?, NULL, ?)",
      )
      .run(tokenHash, codeHash, now, expiresAt, issuedBy);

    logger.info(`[auth] Issued pairing token (expires ${new Date(expiresAt).toISOString()})`);
    return { token, code, expiresAt };
  }

  consumePairingToken(token: string): boolean {
    return this.consumePairingTokenWithStatus(token) === "accepted";
  }

  /**
   * Redeem a pairing credential: either the full one-time token (links and
   * `ARGOS1` codes) or its short code. Both point at the same single-use row.
   */
  consumePairingTokenWithStatus(token: string): PairingTokenConsumption {
    const now = Date.now();
    const shortCode = normalizePairingCode(token);
    const lookup = shortCode
      ? { column: "code_hash", hash: hashSecret(shortCode) }
      : { column: "token_hash", hash: hashSecret(token) };

    const row = this.db
      .query<{ token_hash: string; expires_at: number; consumed_at: number | null }>(
        `SELECT token_hash, expires_at, consumed_at FROM auth_pairing_tokens WHERE ${lookup.column} = ?`,
      )
      .get(lookup.hash);

    if (!row) {
      return "invalid";
    }
    if (row.consumed_at !== null) {
      return "consumed";
    }
    if (now > row.expires_at) {
      return "expired";
    }

    const result = this.db
      .query("UPDATE auth_pairing_tokens SET consumed_at = ? WHERE token_hash = ? AND consumed_at IS NULL")
      .run(now, row.token_hash);

    return result.changes > 0 ? "accepted" : "consumed";
  }

  createSession(
    kind: SessionKind,
    label = "",
    device: SessionDevice = {},
  ): { sessionId: string; secret: string; expiresAt: number } {
    const sessionId = `s-${randomBytes(8).toString("hex")}`;
    const secret = generateSecret();
    const secretHash = hashSecret(secret);
    const now = Date.now();
    const expiresAt = now + SESSION_TTL_MS;

    this.db
      .query(
        "INSERT INTO auth_sessions (id, kind, secret_hash, label, created_at, last_seen_at, expires_at, revoked, device_name, device_platform, client_kind) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)",
      )
      .run(
        sessionId,
        kind,
        secretHash,
        label,
        now,
        now,
        expiresAt,
        trimDeviceField(device.name),
        trimDeviceField(device.platform, 40),
        trimDeviceField(device.clientKind, 40),
      );

    logger.info(`[auth] Created ${kind} session ${sessionId}`);
    return { sessionId, secret, expiresAt };
  }

  verifySession(secret: string): VerifiedSession | null {
    const secretHash = hashSecret(secret);
    const now = Date.now();

    const row = this.db
      .query<{ id: string; kind: string; expires_at: number; revoked: number; last_seen_at: number }>(
        "SELECT id, kind, expires_at, revoked, last_seen_at FROM auth_sessions WHERE secret_hash = ?",
      )
      .get(secretHash);

    if (!row) {
      return null;
    }
    if (row.revoked) {
      return null;
    }
    if (now > row.expires_at) {
      return null;
    }

    if (now - row.last_seen_at > SESSION_SLIDING_THRESHOLD_MS) {
      this.db.query("UPDATE auth_sessions SET last_seen_at = ? WHERE id = ?").run(now, row.id);
    }

    return {
      sessionId: row.id,
      kind: row.kind === "browser" ? "browser-session" : "bearer-session",
    };
  }

  listSessions(): Array<SessionRecord> {
    const now = Date.now();
    const rows = this.db
      .query<{
        id: string;
        kind: string;
        label: string;
        created_at: number;
        last_seen_at: number;
        expires_at: number;
        revoked: number;
        device_name: string | null;
        device_platform: string | null;
        client_kind: string | null;
      }>(
        "SELECT id, kind, label, created_at, last_seen_at, expires_at, revoked, device_name, device_platform, client_kind FROM auth_sessions WHERE revoked = 0 AND expires_at > ? ORDER BY last_seen_at DESC",
      )
      .all(now);

    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as SessionKind,
      label: r.label,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      expiresAt: r.expires_at,
      revoked: r.revoked === 1,
      deviceName: r.device_name ?? null,
      devicePlatform: r.device_platform ?? null,
      clientKind: r.client_kind ?? null,
    }));
  }

  revokeSession(sessionId: string): boolean {
    const result = this.db.query("UPDATE auth_sessions SET revoked = 1 WHERE id = ? AND revoked = 0").run(sessionId);
    if (result.changes > 0) {
      logger.info(`[auth] Revoked session ${sessionId}`);
    }
    return result.changes > 0;
  }

  isSessionActive(sessionId: string): boolean {
    const row = this.db
      .query<{ expires_at: number; revoked: number }>("SELECT expires_at, revoked FROM auth_sessions WHERE id = ?")
      .get(sessionId);
    return Boolean(row && row.revoked === 0 && row.expires_at > Date.now());
  }
}
