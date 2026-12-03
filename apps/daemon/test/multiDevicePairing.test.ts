import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { runMigrations } from "../src/host/db-init";
import { targetsSpecificServer } from "../src/pairCommand";
import { normalizePairingCode, SessionAuthRepository } from "../src/host/session-auth-repository";
import { handlePair, PairAttemptThrottle } from "../src/transport/auth-routes";
import { authorize } from "../src/transport/auth";
import { EventTicketStore } from "../src/transport/event-tickets";
import { resolveReachableOrigins } from "../src/transport/reachable-origins";

/** A v4 database: auth tables without the multi-device columns, upgraded by the real migration. */
function makeMigratedDb() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE auth_sessions (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, secret_hash TEXT NOT NULL, label TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0
  )`);
  db.exec(`CREATE TABLE auth_pairing_tokens (
    token_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    consumed_at INTEGER, issued_by TEXT NOT NULL DEFAULT 'cli'
  )`);
  // Earlier migration steps touch tables this test does not create.
  db.exec("CREATE TABLE agents (id TEXT PRIMARY KEY)");
  db.exec("CREATE TABLE settings_activity (id TEXT PRIMARY KEY, category TEXT, created_at INTEGER)");
  runMigrations(db as any, 4);
  return db;
}

const pairRequest = (body: unknown) =>
  new Request("http://192.168.1.20:9527/api/v1/pair", {
    method: "POST",
    headers: { "user-agent": "ArgosMobile/0.1" },
    body: JSON.stringify(body),
  });

describe("short pairing codes", () => {
  test("normalizes typed codes and rejects other shapes", () => {
    expect(normalizePairingCode("k7qd-m2xp")).toBe("K7QDM2XP");
    expect(normalizePairingCode(" K7QD M2XP ")).toBe("K7QDM2XP");
    expect(normalizePairingCode("OIL0-0000")).toBe("01100000");
    expect(normalizePairingCode("K7QD-M2X")).toBeNull();
    expect(normalizePairingCode("a".repeat(64))).toBeNull();
    expect(normalizePairingCode("K7QD-M2XU")).toBeNull(); // U is not in the alphabet
  });

  test("a code and its token redeem the same single-use pairing", () => {
    const repo = new SessionAuthRepository(makeMigratedDb() as any);
    const first = repo.issuePairingToken("cli");
    expect(first.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);

    expect(repo.consumePairingTokenWithStatus(first.code.toLowerCase())).toBe("accepted");
    expect(repo.consumePairingTokenWithStatus(first.code)).toBe("consumed");
    expect(repo.consumePairingTokenWithStatus(first.token)).toBe("consumed");

    const second = repo.issuePairingToken("cli");
    expect(repo.consumePairingTokenWithStatus(second.token)).toBe("accepted");
    expect(repo.consumePairingTokenWithStatus(second.code)).toBe("consumed");
    expect(repo.consumePairingTokenWithStatus("ZZZZ-ZZZZ")).toBe("invalid");
  });

  test("expired codes are rejected", () => {
    const db = makeMigratedDb();
    const repo = new SessionAuthRepository(db as any);
    const pairing = repo.issuePairingToken("cli");
    db.exec(`UPDATE auth_pairing_tokens SET expires_at = ${Date.now() - 1}`);
    expect(repo.consumePairingTokenWithStatus(pairing.code)).toBe("expired");
  });
});

describe("multi-device pairing", () => {
  test("each device pairs with its own code and appears in the session list with its identity", async () => {
    const repo = new SessionAuthRepository(makeMigratedDb() as any);
    const server = { environmentId: "env-1", version: "0.9.0", name: "minipc" };

    const phone = await handlePair(
      pairRequest({
        code: repo.issuePairingToken().code,
        device: { name: "Pixel 9", platform: "android", clientKind: "mobile" },
      }),
      repo,
      { server },
    );
    const tablet = await handlePair(
      pairRequest({ code: repo.issuePairingToken().code, device: { name: "Tab S9", platform: "android" } }),
      repo,
      { server },
    );

    const phoneBody = (await phone.json()) as { ok: boolean; sessionId: string; sessionToken: string; server: unknown };
    expect(phone.status).toBe(200);
    expect(phoneBody.ok).toBe(true);
    expect(phoneBody.server).toEqual(server);
    expect(typeof phoneBody.sessionToken).toBe("string");
    expect(tablet.status).toBe(200);

    const sessions = repo.listSessions();
    expect(sessions.map((session) => session.deviceName).sort()).toEqual(["Pixel 9", "Tab S9"]);
    expect(sessions.find((session) => session.deviceName === "Pixel 9")).toMatchObject({
      kind: "bearer",
      devicePlatform: "android",
      clientKind: "mobile",
    });

    // Revoking one device leaves the other signed in.
    expect(repo.revokeSession(phoneBody.sessionId)).toBe(true);
    expect(repo.verifySession(phoneBody.sessionToken)).toBeNull();
    expect(repo.listSessions().map((session) => session.deviceName)).toEqual(["Tab S9"]);
  });

  test("repeated failures from one peer are throttled without affecting other peers", async () => {
    const repo = new SessionAuthRepository(makeMigratedDb() as any);
    const throttle = new PairAttemptThrottle(3, 60_000);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await handlePair(pairRequest({ code: "ZZZZ-ZZZZ" }), repo, {
        peerAddress: "10.0.0.9",
        throttle,
      });
      expect(response.status).toBe(401);
    }

    const valid = repo.issuePairingToken().code;
    const blocked = await handlePair(pairRequest({ code: valid }), repo, { peerAddress: "10.0.0.9", throttle });
    expect(blocked.status).toBe(429);

    const otherPeer = await handlePair(pairRequest({ code: valid }), repo, { peerAddress: "10.0.0.10", throttle });
    expect(otherPeer.status).toBe(200);
  });
});

describe("loopback trust", () => {
  const config = { exposureMode: "network-accessible" as const, verifySession: async () => null };

  test("a spoofed loopback Host header from a LAN peer is not trusted", async () => {
    const result = await authorize(new Request("http://127.0.0.1:9527/api/v1/pair/token"), config, "192.168.1.50");
    expect(result).toMatchObject({ ok: false, status: 401 });
  });

  test("a loopback peer with a loopback host is trusted", async () => {
    const result = await authorize(new Request("http://127.0.0.1:9527/api/v1/pair/token"), config, "127.0.0.1");
    expect(result).toMatchObject({ ok: true, context: { credentialKind: "desktop-bootstrap", isLoopback: true } });
    const mapped = await authorize(new Request("http://localhost:9527/api/v1/route"), config, "::ffff:127.0.0.1");
    expect(mapped).toMatchObject({ ok: true });
  });

  test("a local reverse proxy forwarding a public Host stays untrusted", async () => {
    const result = await authorize(new Request("https://argos.example.test/api/v1/route"), config, "127.0.0.1");
    expect(result).toMatchObject({ ok: false, status: 401 });
  });
});

describe("event tickets", () => {
  const context = {
    credentialKind: "bearer-session" as const,
    sessionId: "s-phone",
    exposureMode: "network-accessible" as const,
    isLoopback: false,
  };

  test("a ticket returns its session context exactly once", () => {
    const store = new EventTicketStore();
    const { ticket } = store.issue(context);
    expect(store.consume(ticket)).toEqual(context);
    expect(store.consume(ticket)).toBeNull();
    expect(store.consume("not-a-ticket")).toBeNull();
  });

  test("an expired ticket is rejected", () => {
    const store = new EventTicketStore(-1);
    const { ticket } = store.issue(context);
    expect(store.consume(ticket)).toBeNull();
  });
});

describe("reachable origins", () => {
  const interfaces = {
    lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
    eth0: [
      { address: "192.168.1.20", family: "IPv4", internal: false },
      { address: "fe80::1", family: "IPv6", internal: false },
    ],
    tailscale0: [{ address: "100.64.0.7", family: "IPv4", internal: false }],
    apipa: [{ address: "169.254.3.3", family: "IPv4", internal: false }],
  };

  test("a wildcard bind expands to dialable interface addresses", () => {
    expect(resolveReachableOrigins("0.0.0.0", 9527, interfaces)).toEqual([
      "http://192.168.1.20:9527",
      "http://100.64.0.7:9527",
    ]);
  });

  test("specific and loopback binds", () => {
    expect(resolveReachableOrigins("192.168.1.20", 9527, interfaces)).toEqual(["http://192.168.1.20:9527"]);
    expect(resolveReachableOrigins("127.0.0.1", 9527, interfaces)).toEqual([]);
  });
});

describe("pair command target", () => {
  test("asks the loopback daemon only when no specific server is named", () => {
    expect(targetsSpecificServer(undefined, undefined)).toBe(false);
    expect(targetsSpecificServer("127.0.0.1", undefined)).toBe(false);
    expect(targetsSpecificServer("0.0.0.0", undefined)).toBe(false);
    expect(targetsSpecificServer("100.104.2.3", undefined)).toBe(true);
    expect(targetsSpecificServer(undefined, "/srv/argos")).toBe(true);
    expect(targetsSpecificServer("0.0.0.0", "/srv/argos")).toBe(true);
  });
});
