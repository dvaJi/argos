/**
 * Command receipts: a client-generated `commandId` makes a turn-affecting
 * route idempotent. A client that lost the response (timeout, dropped
 * connection) retries with the same id and gets the original result instead
 * of starting a second turn (docs/issues/command-receipts).
 *
 * Only successful results are stored: a failed command leaves no receipt, so
 * its retry runs fresh. Known gap: a crash after the route wrote its rows but
 * before the receipt was stored can still duplicate on retry (phase 4 moves
 * both into one transaction).
 */

export const COMMAND_RECEIPTS_DDL = `CREATE TABLE IF NOT EXISTS daemon_command_receipts (
    command_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    route TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`;

export const COMMAND_RECEIPTS_INDEX = `CREATE INDEX IF NOT EXISTS idx_daemon_command_receipts_created ON daemon_command_receipts(created_at)`;

/** Receipts older than this are pruned at boot; retries happen within seconds. */
export const COMMAND_RECEIPT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export class CommandIdConflictError extends Error {
  readonly code = "COMMAND_ID_CONFLICT";

  constructor(commandId: string) {
    super(`Command id ${commandId} was already used for a different session or route.`);
    this.name = "CommandIdConflictError";
  }
}

interface ReceiptDb {
  prepare(sql: string): {
    get(...params: Array<unknown>): unknown;
    run(...params: Array<unknown>): unknown;
  };
}

interface CommandKey {
  commandId: string;
  sessionId: string;
  route: string;
}

export class CommandReceiptStore {
  /** Commands still running: a concurrent duplicate awaits the same promise. */
  private readonly inflight = new Map<string, { key: CommandKey; promise: Promise<unknown> }>();

  constructor(
    private readonly db: ReceiptDb,
    private readonly now: () => number = Date.now,
  ) {}

  /** Runs `execute` once per command id; repeats return the first result. */
  async run<T>(key: CommandKey, execute: () => Promise<T>): Promise<T> {
    const running = this.inflight.get(key.commandId);
    if (running) {
      this.assertSameCommand(running.key, key);
      return (await running.promise) as T;
    }
    const stored = this.db
      .prepare("SELECT session_id, route, result_json FROM daemon_command_receipts WHERE command_id = ?")
      .get(key.commandId) as { session_id: string; route: string; result_json: string } | null | undefined;
    if (stored) {
      this.assertSameCommand({ commandId: key.commandId, sessionId: stored.session_id, route: stored.route }, key);
      return JSON.parse(stored.result_json) as T;
    }
    const promise = (async () => {
      const result = await execute();
      this.db
        .prepare(
          "INSERT OR REPLACE INTO daemon_command_receipts (command_id, session_id, route, result_json, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(key.commandId, key.sessionId, key.route, JSON.stringify(result ?? null), this.now());
      return result;
    })();
    this.inflight.set(key.commandId, { key, promise });
    try {
      return await promise;
    } finally {
      this.inflight.delete(key.commandId);
    }
  }

  prune(maxAgeMs: number = COMMAND_RECEIPT_TTL_MS): void {
    this.db.prepare("DELETE FROM daemon_command_receipts WHERE created_at < ?").run(this.now() - maxAgeMs);
  }

  private assertSameCommand(existing: CommandKey, incoming: CommandKey): void {
    if (existing.sessionId !== incoming.sessionId || existing.route !== incoming.route) {
      throw new CommandIdConflictError(incoming.commandId);
    }
  }
}
