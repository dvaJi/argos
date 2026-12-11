/**
 * Command receipts: a client-generated `commandId` makes a turn-affecting
 * route idempotent. A client that lost the response (timeout, dropped
 * connection) retries with the same id and gets the original result instead
 * of starting a second turn (docs/issues/command-receipts).
 *
 * A receipt is written as pending before the command runs and filled in with
 * the result after. A failed command deletes it, so its retry runs fresh. A
 * pending receipt with nothing in flight was left by a crashed daemon: the
 * caller's `recover` looks for the command's effect (its delivery tag on the
 * user message or queued input) and returns its result, or null to run again.
 */

export const COMMAND_RECEIPTS_DDL = `CREATE TABLE IF NOT EXISTS daemon_command_receipts (
    command_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    route TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`;

export const COMMAND_RECEIPTS_INDEX = `CREATE INDEX IF NOT EXISTS idx_daemon_command_receipts_created ON daemon_command_receipts(created_at)`;

/** `result_json` of a receipt whose command has not finished yet. */
const PENDING_RESULT = '{"__commandPending":true}';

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

  /**
   * Runs `execute` once per command id; repeats return the first result.
   * `recover` resolves a command a crash interrupted (see the file comment).
   */
  async run<T>(key: CommandKey, execute: () => Promise<T>, recover?: () => Promise<T | null>): Promise<T> {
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
      if (stored.result_json !== PENDING_RESULT) {
        return JSON.parse(stored.result_json) as T;
      }
    }
    const orphaned = Boolean(stored);
    const promise = (async () => {
      if (orphaned) {
        const recovered = recover ? await recover() : null;
        if (recovered !== null && recovered !== undefined) {
          this.storeResult(key.commandId, recovered);
          return recovered;
        }
      }
      this.db
        .prepare(
          "INSERT OR REPLACE INTO daemon_command_receipts (command_id, session_id, route, result_json, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(key.commandId, key.sessionId, key.route, PENDING_RESULT, this.now());
      let result: T;
      try {
        result = await execute();
      } catch (error) {
        this.db.prepare("DELETE FROM daemon_command_receipts WHERE command_id = ?").run(key.commandId);
        throw error;
      }
      this.storeResult(key.commandId, result);
      return result;
    })();
    this.inflight.set(key.commandId, { key, promise });
    try {
      return await promise;
    } finally {
      this.inflight.delete(key.commandId);
    }
  }

  private storeResult(commandId: string, result: unknown): void {
    this.db
      .prepare("UPDATE daemon_command_receipts SET result_json = ? WHERE command_id = ?")
      .run(JSON.stringify(result ?? null), commandId);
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
