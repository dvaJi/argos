import { existsSync } from "node:fs";
import { BunPathResolver } from "./host/bun-paths";
import { initializeDatabase } from "./host/db-init";
import { SessionAuthRepository } from "./host/session-auth-repository";
import { mergeOptions, parseArgs } from "./lifecycle";
import { logger } from "./logging";
import { formatPairingInstructions } from "./transport/pairing-output";
import { resolveReachableOrigins } from "./transport/reachable-origins";

type PairTokenResponse = {
  ok: boolean;
  pairingUrl?: string;
  shortCode?: string;
  reachableOrigins?: Array<string>;
  expiresAt?: number;
  error?: { message?: string };
};

/**
 * `argos-daemon pair [--port <p>] [--host <h>] [--data-dir <d>]`: print a new
 * one-time pairing entry so another device can join without restarting the server.
 *
 * First asks the running daemon over loopback (trusted, and it knows its real
 * bind). A daemon bound to one specific address (e.g. a Tailscale IP) has no
 * loopback listener, so the command then writes the pairing token straight into
 * the server's database, which the running daemon reads when the code is redeemed.
 *
 * An explicit `--data-dir`, or a `--host` that is neither loopback nor a wildcard,
 * names one specific server, so the command goes straight to that database: a
 * different daemon answering on loopback must not receive the code instead.
 */
export async function runPairCommand(args: Array<string>, env: NodeJS.ProcessEnv): Promise<number> {
  const parsed = parseArgs(["", "", ...args]);
  const opts = mergeOptions(parsed, env);
  const port = opts.port ?? 9527;
  const loopbackOrigin = `http://127.0.0.1:${port}`;

  if (!targetsSpecificServer(parsed.host, parsed.dataDir)) {
    const viaHttp = await issueViaLoopback(loopbackOrigin);
    if (viaHttp) {
      return viaHttp === "error" ? 1 : 0;
    }
  }

  const dbPath = new BunPathResolver(opts.dataDir).getDatabasePath();
  if (!existsSync(dbPath)) {
    console.error(
      `No Argos daemon answered on ${loopbackOrigin} and no server database was found at ${dbPath}.\n` +
        "Pass --port and/or --data-dir to match the running server.",
    );
    return 1;
  }

  logger.setLevel("warn" as any);
  const db = await initializeDatabase(dbPath);
  try {
    const pairing = new SessionAuthRepository(db).issuePairingToken("cli");
    // Without an explicit --host/ARGOS_HOST the bind is unknown; list every dialable interface.
    const bindHost = parsed.host || env.ARGOS_HOST || "0.0.0.0";
    const reachableOrigins = resolveReachableOrigins(bindHost, port);
    console.log(
      formatPairingInstructions({
        token: pairing.token,
        shortCode: pairing.code,
        expiresAt: pairing.expiresAt,
        reachableOrigins,
        fallbackOrigin: loopbackOrigin,
      }),
    );
    return 0;
  } finally {
    db.close?.();
  }
}

const LOOPBACK_OR_WILDCARD_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0", "::", "[::]"]);

/** Whether the CLI flags name one specific server rather than "whatever answers on loopback". */
export function targetsSpecificServer(host: string | undefined, dataDir: string | undefined): boolean {
  if (dataDir) {
    return true;
  }
  return host !== undefined && host !== "" && !LOOPBACK_OR_WILDCARD_HOSTS.has(host.toLowerCase());
}

/** Returns "ok"/"error" when a daemon answered on loopback, or null when nothing is listening there. */
async function issueViaLoopback(origin: string): Promise<"ok" | "error" | null> {
  let body: PairTokenResponse;
  try {
    const response = await fetch(`${origin}/api/v1/pair/token?issuedBy=cli`, {
      method: "POST",
      signal: AbortSignal.timeout(3000),
    });
    body = (await response.json()) as PairTokenResponse;
  } catch {
    return null;
  }

  const token = body.pairingUrl ? new URL(body.pairingUrl).searchParams.get("token") : null;
  if (!body.ok || !token || !body.shortCode || !body.expiresAt) {
    console.error(`The daemon refused to issue a pairing code: ${body.error?.message ?? "unknown error"}`);
    return "error";
  }

  console.log(
    formatPairingInstructions({
      token,
      shortCode: body.shortCode,
      expiresAt: body.expiresAt,
      reachableOrigins: body.reachableOrigins ?? [],
      fallbackOrigin: origin,
    }),
  );
  return "ok";
}
