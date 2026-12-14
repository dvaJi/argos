import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import path from "node:path";
import type { Database as BunDatabase } from "bun:sqlite";
import type { ProviderExecutionPort } from "@argos/backend-core";
import type { CreateSessionInput, SendMessageInput } from "@argos/shared/types/agent-interface";
import type {
  TriggerRun,
  TriggerRunCounts,
  TriggerRunFilter,
  TriggerRunStatus,
  TriggerTrust,
  TriggerType,
} from "@argos/shared/triggers";
import type { AgentModel } from "./agentModel";
import { RESTRICTED_ACP_ERROR } from "./agentModel";
import type { WaitForTurn } from "./orchestrationWait";
import { sendOrQueue } from "./sessionBusy";

/** Where a run goes, fixed when its event arrives: later edits must not change the trust it was accepted under. */
export interface TriggerRunTarget {
  agentId: string;
  sessionId: string | null;
  projectDir: string | null;
  worktreeBase: string | null;
  trust: TriggerTrust;
}

interface RunRow {
  id: string;
  trigger_id: string;
  trigger_name: string;
  trigger_type: TriggerType;
  status: TriggerRunStatus;
  label: string;
  text: string;
  target_json: string;
  session_id: string | null;
  error: string | null;
  queued_at: number;
  started_at: number | null;
  finished_at: number | null;
}

interface TriggerWorkspacePort {
  registerWorkspace(path: string): Promise<void>;
  createGitWorktree(input: {
    workspacePath: string;
    baseBranch: string;
    fromRemote: boolean;
  }): Promise<{ worktreePath: string }>;
}

interface TriggerSessionPort {
  create(input: CreateSessionInput, webContentsId: number): Promise<{ id: string }>;
  get(sessionId: string): Promise<{ providerId?: string | null } | null>;
  setRestricted?(sessionId: string, enabled: boolean): Promise<void>;
  queuePendingInput?(sessionId: string, input: SendMessageInput): Promise<unknown>;
  deletePendingInput?(sessionId: string, itemId: string): Promise<void>;
  resumePendingQueue?(sessionId: string): Promise<void>;
}

export interface TriggerRunDeps {
  db: BunDatabase;
  sessionRepository: TriggerSessionPort;
  providerExecutionPort: Pick<ProviderExecutionPort, "sendMessage" | "getActiveGeneration" | "cancelGeneration">;
  resolveAgentModel(agentId: string): Promise<AgentModel>;
  workspace: TriggerWorkspacePort;
  waitForTurn: WaitForTurn;
}

interface TriggerRunHost {
  /** The trigger's current limit; null when it is off or gone, so nothing starts. */
  limitFor(triggerId: string): number | null;
  /** A run reached its agent (null) or could not. */
  onDispatched(triggerId: string, error: string | null): void;
  onChanged(triggerId: string): void;
}

export const MAX_QUEUED_RUNS = 200;
const MAX_FINISHED_RUNS = 100;
/** See `fail`. */
export const AFTER_FAILURE_MS = 500;
const LISTED_QUEUED = 50;
const LISTED_RECENT = 50;
const DAY_MS = 24 * 60 * 60_000;
const ACTIVE = "('starting', 'running', 'waiting')";
const FINISHED = "('done', 'failed', 'cancelled')";

/** The queue and history of trigger runs. The table is the queue, so waiting events survive a restart. */
export class TriggerRunQueue {
  private readonly following = new Map<string, AbortController>();
  /** Runs whose prompt waits in a busy chat: run id → pending input id. */
  private readonly pendingInputs = new Map<string, string>();
  private held = false;
  private stopped = false;
  /** Worktrees are created one at a time: parallel git fetches in one repository fight over ref locks. */
  private worktreeQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly deps: TriggerRunDeps,
    private readonly host: TriggerRunHost,
  ) {
    deps.db.exec(`
      CREATE TABLE IF NOT EXISTS argos_trigger_runs (
        id TEXT PRIMARY KEY,
        trigger_id TEXT NOT NULL,
        trigger_name TEXT NOT NULL,
        trigger_type TEXT NOT NULL,
        status TEXT NOT NULL,
        label TEXT NOT NULL,
        text TEXT NOT NULL,
        target_json TEXT NOT NULL,
        session_id TEXT,
        error TEXT,
        queued_at INTEGER NOT NULL,
        started_at INTEGER,
        finished_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_argos_trigger_runs_queue
        ON argos_trigger_runs(trigger_id, status, queued_at);
    `);
  }

  /** Keeps events waiting until `resume`, e.g. while MCP servers start. */
  hold(): void {
    this.stopped = false;
    this.held = true;
  }

  /** Follows the runs a previous process left active, then starts waiting ones. */
  resume(): void {
    this.held = false;
    this.stopped = false;
    const left = this.deps.db
      .prepare(`SELECT * FROM argos_trigger_runs WHERE status IN ${ACTIVE}`)
      .all() as Array<RunRow>;
    for (const row of left) {
      if (this.following.has(row.id)) {
        continue;
      }
      if (row.status !== "starting") {
        void this.track(row, (signal) => this.follow(row.id, row.session_id!, signal, true));
      } else if (row.session_id) {
        // The prompt may or may not have been sent; sending it again could run the work twice.
        this.finish(row.id, "failed", "Argos restarted while this run was starting.");
      } else {
        this.deps.db
          .prepare("UPDATE argos_trigger_runs SET status = 'queued', started_at = NULL WHERE id = ?")
          .run(row.id);
      }
    }
    const waiting = this.deps.db
      .prepare("SELECT DISTINCT trigger_id AS id FROM argos_trigger_runs WHERE status = 'queued'")
      .all() as Array<{ id: string }>;
    for (const { id } of waiting) {
      this.pump(id);
    }
  }

  /** Daemon shutdown: rows stay as they are for the next `resume`. */
  stop(): void {
    this.stopped = true;
    for (const controller of this.following.values()) {
      controller.abort();
    }
    this.following.clear();
  }

  isFull(triggerId: string): boolean {
    const { count } = this.deps.db
      .prepare("SELECT COUNT(*) AS count FROM argos_trigger_runs WHERE trigger_id = ? AND status = 'queued'")
      .get(triggerId) as { count: number };
    return count >= MAX_QUEUED_RUNS;
  }

  enqueue(input: {
    trigger: { id: string; name: string; type: TriggerType };
    label: string;
    text: string;
    target: TriggerRunTarget;
  }): void {
    this.deps.db
      .prepare(
        `INSERT INTO argos_trigger_runs
         (id, trigger_id, trigger_name, trigger_type, status, label, text, target_json, queued_at)
         VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        input.trigger.id,
        input.trigger.name,
        input.trigger.type,
        input.label,
        input.text,
        JSON.stringify(input.target),
        Date.now(),
      );
    this.host.onChanged(input.trigger.id);
    this.pump(input.trigger.id);
  }

  /** Starts waiting runs while there is room. Synchronous up to the claim, so a slot is never taken twice. */
  pump(triggerId: string): void {
    while (!this.held && !this.stopped) {
      const limit = this.host.limitFor(triggerId);
      const { active } = this.deps.db
        .prepare(`SELECT COUNT(*) AS active FROM argos_trigger_runs WHERE trigger_id = ? AND status IN ${ACTIVE}`)
        .get(triggerId) as { active: number };
      if (limit === null || active >= limit) {
        return;
      }
      const row = this.deps.db
        .prepare(
          `SELECT * FROM argos_trigger_runs WHERE trigger_id = ? AND status = 'queued'
           ORDER BY queued_at, rowid LIMIT 1`,
        )
        .get(triggerId) as RunRow | null;
      if (!row) {
        return;
      }
      this.deps.db
        .prepare("UPDATE argos_trigger_runs SET status = 'starting', started_at = ? WHERE id = ?")
        .run(Date.now(), row.id);
      this.host.onChanged(triggerId);
      void this.track(row, (signal) => this.execute(row, signal));
    }
  }

  list(filter: TriggerRunFilter = {}): { runs: Array<TriggerRun>; counts: TriggerRunCounts } {
    const scope = filter.triggerId ? "trigger_id = $trigger" : "$trigger IS NULL";
    const params = { $trigger: filter.triggerId ?? null };
    const select = (where: string, order: string, limit = -1) =>
      this.deps.db
        .prepare(`SELECT * FROM argos_trigger_runs WHERE ${scope} AND ${where} ORDER BY ${order} LIMIT ${limit}`)
        .all(params) as Array<RunRow>;
    const rows = [
      ...select(`status IN ${ACTIVE}`, "started_at, rowid"),
      ...select("status = 'queued'", "queued_at, rowid", LISTED_QUEUED),
      ...select(
        filter.failedOnly ? "status = 'failed'" : `status IN ${FINISHED}`,
        "finished_at DESC, rowid DESC",
        LISTED_RECENT,
      ),
    ];
    const counts = this.deps.db
      .prepare(
        `SELECT
           COALESCE(SUM(status IN ('starting', 'running')), 0) AS running,
           COALESCE(SUM(status = 'waiting'), 0) AS waiting,
           COALESCE(SUM(status = 'queued'), 0) AS queued,
           COALESCE(SUM(status = 'failed' AND finished_at > ${Date.now() - DAY_MS}), 0) AS failed
         FROM argos_trigger_runs WHERE ${scope}`,
      )
      .get(params) as TriggerRunCounts;
    return { runs: rows.map(toRun), counts };
  }

  /** Removes a waiting run or stops an active one. False when it had already ended. */
  async cancel(id: string): Promise<boolean> {
    const row = this.deps.db.prepare("SELECT * FROM argos_trigger_runs WHERE id = ?").get(id) as RunRow | null;
    // Marked first: a stopped turn can still end as a success, which must not replace this status.
    if (!row || !this.finish(id, "cancelled", null)) {
      return false;
    }
    this.following.get(id)?.abort();
    try {
      // A run that is still starting cleans up after itself once its prompt is out (see `execute`).
      if (row.session_id && (row.status === "running" || row.status === "waiting")) {
        await this.stopTurn(id, row.session_id);
      }
    } finally {
      this.pump(row.trigger_id);
    }
    return true;
  }

  clearQueue(triggerId?: string): number {
    const rows = this.deps.db
      .prepare("SELECT id FROM argos_trigger_runs WHERE status = 'queued' AND (?1 IS NULL OR trigger_id = ?1)")
      .all(triggerId ?? null) as Array<{ id: string }>;
    for (const { id } of rows) {
      this.finish(id, "cancelled", null);
    }
    return rows.length;
  }

  /** A deleted trigger takes its queue and history with it; active runs finish on their own. */
  forget(triggerId: string): void {
    this.deps.db
      .prepare(`DELETE FROM argos_trigger_runs WHERE trigger_id = ? AND status NOT IN ${ACTIVE}`)
      .run(triggerId);
  }

  private async track(row: RunRow, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const controller = new AbortController();
    this.following.set(row.id, controller);
    try {
      await work(controller.signal);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (controller.signal.aborted) {
        console.warn(`[trigger:${row.trigger_name}] Run ended after it was stopped: ${message}`);
      } else if (await this.fail(row.id, message, controller.signal)) {
        this.host.onDispatched(row.trigger_id, message);
      }
    } finally {
      if (this.following.get(row.id) === controller) {
        this.following.delete(row.id);
      }
      this.pendingInputs.delete(row.id);
      this.pump(row.trigger_id);
    }
  }

  /**
   * Fails a run, after a short wait if it had reached its agent. A service manager stops the daemon and its agents together, and agents often die
   * first: ending their runs at once would blame the agent and start waiting events in a daemon about to exit.
   */
  private async fail(id: string, error: string, signal: AbortSignal): Promise<boolean> {
    const row = this.deps.db.prepare("SELECT session_id FROM argos_trigger_runs WHERE id = ?").get(id) as {
      session_id: string | null;
    } | null;
    if (row?.session_id) {
      await new Promise((resolve) => setTimeout(resolve, AFTER_FAILURE_MS));
    }
    return !signal.aborted && this.finish(id, "failed", error);
  }

  private async execute(row: RunRow, signal: AbortSignal): Promise<void> {
    const target = JSON.parse(row.target_json) as TriggerRunTarget;
    const sessionId = await this.openSession(target);
    if (signal.aborted) {
      return;
    }
    this.deps.db.prepare("UPDATE argos_trigger_runs SET session_id = ? WHERE id = ?").run(sessionId, row.id);
    // Queued inputs keep their provenance so an outside event stays untrusted.
    const sent = await sendOrQueue(this.deps, sessionId, {
      text: row.text,
      provenance: { trust: target.trust === "outside" ? "untrusted" : "owner", runKind: "event" },
    });
    if (sent.mode === "queued" && sent.pendingInputId) {
      this.pendingInputs.set(row.id, sent.pendingInputId);
    }
    if (signal.aborted) {
      if (!this.stopped) {
        await this.stopTurn(row.id, sessionId);
      }
      return;
    }
    this.setStatus(row.id, "running");
    this.host.onDispatched(row.trigger_id, null);
    await this.follow(row.id, sessionId, signal, false);
  }

  /** Holds the run's slot until its turn ends. */
  private async follow(id: string, sessionId: string, signal: AbortSignal, restarted: boolean): Promise<void> {
    while (!signal.aborted) {
      const outcome = await this.deps.waitForTurn(sessionId, {
        signal,
        onNeedsUser: (needsUser) => {
          if (!signal.aborted) {
            this.setStatus(id, needsUser ? "waiting" : "running");
          }
        },
      });
      // One wait is capped at 30 minutes; a longer run still owns its slot.
      if (signal.aborted || outcome === "timeout") {
        continue;
      }
      if (outcome === "done") {
        this.finish(id, "done", null);
      } else if (outcome === "not_found") {
        this.finish(id, "failed", "The chat was deleted.");
      } else {
        const reason = restarted
          ? "Argos restarted during this run."
          : "The agent stopped with an error. Open the chat for details.";
        await this.fail(id, reason, signal);
      }
      return;
    }
  }

  private async stopTurn(runId: string, sessionId: string): Promise<void> {
    const pendingId = this.pendingInputs.get(runId);
    if (pendingId && this.deps.sessionRepository.deletePendingInput) {
      try {
        // Still behind someone else's turn in a shared chat: that turn is not ours to stop.
        await this.deps.sessionRepository.deletePendingInput(sessionId, pendingId);
        return;
      } catch {
        // Already delivered, so the active turn is this run's.
      }
    }
    await this.deps.providerExecutionPort.cancelGeneration(sessionId);
  }

  private async openSession(target: TriggerRunTarget): Promise<string> {
    const { sessionRepository } = this.deps;
    const outside = target.trust === "outside";
    if (target.sessionId) {
      if (outside) {
        // Checked before restricting: that flag is permanent and would lock the user out of the session.
        const session = await sessionRepository.get(target.sessionId);
        if (session?.providerId === "acp") {
          throw new Error(RESTRICTED_ACP_ERROR);
        }
        await sessionRepository.setRestricted?.(target.sessionId, true);
      }
      return target.sessionId;
    }
    const { providerId, modelId, permissionMode } = await this.deps.resolveAgentModel(target.agentId);
    if (outside && providerId === "acp") {
      throw new Error(RESTRICTED_ACP_ERROR);
    }
    const projectDir = await this.prepareProjectDir(target);
    const session = await sessionRepository.create(
      {
        agentId: target.agentId,
        message: "",
        providerId,
        modelId,
        ...(projectDir && { projectDir }),
        restricted: outside,
        // An owner trigger acts as the user: inherit the agent's permission mode.
        // Outside runs stay default; their read-only restriction is enforced first anyway.
        permissionMode: outside ? "default" : permissionMode,
      },
      -1,
    );
    return session.id;
  }

  /** The folder a new session opens: the trigger's project, or a fresh worktree of it. */
  private async prepareProjectDir({ projectDir, worktreeBase }: TriggerRunTarget): Promise<string | null> {
    if (!projectDir) {
      return null;
    }
    assertProjectDir(projectDir);
    if (!worktreeBase) {
      return projectDir;
    }
    const { workspace } = this.deps;
    const created = this.worktreeQueue.then(async () => {
      await workspace.registerWorkspace(projectDir);
      return await workspace.createGitWorktree({
        workspacePath: projectDir,
        baseBranch: worktreeBase,
        fromRemote: true,
      });
    });
    this.worktreeQueue = created.catch(() => undefined);
    return (await created).worktreePath;
  }

  private setStatus(id: string, status: "running" | "waiting"): void {
    const row = this.deps.db
      .prepare(
        `UPDATE argos_trigger_runs SET status = ?1 WHERE id = ?2 AND status IN ${ACTIVE} AND status != ?1
         RETURNING trigger_id`,
      )
      .get(status, id) as { trigger_id: string } | null;
    if (row) {
      this.host.onChanged(row.trigger_id);
    }
  }

  /** Ends a run once; false when it had already ended. The prompt is erased: it can hold a whole webhook payload. */
  private finish(id: string, status: "done" | "failed" | "cancelled", error: string | null): boolean {
    const row = this.deps.db
      .prepare(
        `UPDATE argos_trigger_runs SET status = ?, error = ?, finished_at = ?, text = ''
         WHERE id = ? AND status NOT IN ${FINISHED} RETURNING trigger_id`,
      )
      .get(status, error, Date.now(), id) as { trigger_id: string } | null;
    if (!row) {
      return false;
    }
    this.deps.db
      .prepare(
        `DELETE FROM argos_trigger_runs WHERE id IN (
           SELECT id FROM argos_trigger_runs WHERE trigger_id = ? AND status IN ${FINISHED}
           ORDER BY finished_at DESC, rowid DESC LIMIT -1 OFFSET ${MAX_FINISHED_RUNS})`,
      )
      .run(row.trigger_id);
    this.host.onChanged(row.trigger_id);
    return true;
  }
}

export function assertProjectDir(projectDir: string): void {
  if (!path.isAbsolute(projectDir) || !statSync(projectDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`The project folder must be an existing absolute path on the daemon machine: ${projectDir}`);
  }
}

function toRun(row: RunRow): TriggerRun {
  return {
    id: row.id,
    triggerId: row.trigger_id,
    triggerName: row.trigger_name,
    triggerType: row.trigger_type,
    status: row.status,
    label: row.label,
    sessionId: row.session_id,
    error: row.error,
    queuedAt: row.queued_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}
