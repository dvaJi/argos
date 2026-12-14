import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Database as BunDatabase } from "bun:sqlite";
import type { IEventPublisher } from "@argos/backend-core";
import type {
  TriggerConfig,
  TriggerRecord,
  TriggerRun,
  TriggerRunCounts,
  TriggerRunFilter,
  TriggerTrust,
  TriggerType,
  TriggerUpsertInput,
  TriggerWhen,
} from "@argos/shared/triggers";
import { triggersUpdatedEvent } from "@argos/shared-contracts/events/triggers.events";
import { triggerDefinition, validateTriggerConfig } from "./triggers/registry";
import type { TriggerEvent, TriggerSource, TriggerSourceContext, TriggerStateStore } from "./triggers/types";
import { describeEvent, matchesWhen, renderTemplate } from "./triggers/util";
import { assertProjectDir, MAX_QUEUED_RUNS, TriggerRunQueue } from "./triggerRuns";
import type { TriggerRunDeps } from "./triggerRuns";

interface TriggerRow {
  id: string;
  name: string;
  type: TriggerType;
  config_json: string;
  prompt: string;
  agent_id: string;
  session_id: string | null;
  project_dir: string | null;
  worktree_base: string | null;
  max_concurrent: number | null;
  trust: TriggerTrust;
  enabled: number;
  secret: string | null;
  when_json: string | null;
  last_run_at: number | null;
  last_event_at: number | null;
  last_error: string | null;
  state_json: string | null;
  created_at: number;
  updated_at: number;
}

const DEDUPE_TTL_MS = 10 * 60_000;
const DEDUPE_MAX = 200;

export class DaemonTriggerRuntime {
  private readonly running = new Map<string, { source: TriggerSource; controller: AbortController }>();
  private readonly stateCache = new Map<string, Record<string, unknown>>();
  private origin: string | null = null;
  private stopped = false;
  private reconciling = false;
  private reconcileQueued = false;
  private readonly runs: TriggerRunQueue;

  constructor(
    private readonly deps: TriggerRunDeps & {
      db: BunDatabase;
      eventPublisher: Pick<IEventPublisher, "publish">;
      dataDir?: string;
    },
  ) {
    this.ensureSchema();
    this.runs = new TriggerRunQueue(deps, {
      limitFor: (id) => this.limitFor(id),
      onDispatched: (id, error) => this.setStatus(id, { lastRunAt: Date.now(), lastError: error }),
      onChanged: (id) => this.publish(id),
    });
  }

  private ensureSchema(): void {
    this.deps.db.exec(`
      CREATE TABLE IF NOT EXISTS argos_triggers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        config_json TEXT NOT NULL,
        prompt TEXT NOT NULL,
        agent_id TEXT NOT NULL DEFAULT 'argos',
        session_id TEXT,
        project_dir TEXT,
        worktree_base TEXT,
        max_concurrent INTEGER,
        trust TEXT NOT NULL DEFAULT 'outside',
        enabled INTEGER NOT NULL DEFAULT 1,
        secret TEXT,
        when_json TEXT NOT NULL DEFAULT '{}',
        last_run_at INTEGER,
        last_event_at INTEGER,
        last_error TEXT,
        state_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
    const columns = new Set(
      (this.deps.db.prepare("PRAGMA table_info(argos_triggers)").all() as Array<{ name: string }>).map(
        (column) => column.name,
      ),
    );
    for (const [name, ddl] of [
      ["when_json", "TEXT NOT NULL DEFAULT '{}'"],
      ["last_event_at", "INTEGER"],
      ["project_dir", "TEXT"],
      ["worktree_base", "TEXT"],
      ["max_concurrent", "INTEGER"],
      ["state_json", "TEXT NOT NULL DEFAULT '{}'"],
    ] as Array<[string, string]>) {
      if (!columns.has(name)) {
        this.deps.db.exec(`ALTER TABLE argos_triggers ADD COLUMN ${name} ${ddl}`);
      }
    }
  }

  /** `holdRuns` keeps events waiting until `resumeRuns`; by default runs start right away. */
  start(options: { holdRuns?: boolean } = {}): void {
    this.stopped = false;
    if (options.holdRuns) {
      this.runs.hold();
    } else {
      this.runs.resume();
    }
    void this.reconcile();
  }

  resumeRuns(): void {
    if (!this.stopped) {
      this.runs.resume();
    }
  }

  listRuns(filter?: TriggerRunFilter): { runs: Array<TriggerRun>; counts: TriggerRunCounts } {
    return this.runs.list(filter);
  }

  cancelRun(id: string): Promise<boolean> {
    return this.runs.cancel(id);
  }

  clearQueue(triggerId?: string): number {
    return this.runs.clearQueue(triggerId);
  }

  setOrigin(origin: string): void {
    this.origin = origin.replace(/\/+$/, "");
  }

  stop(): void {
    this.stopped = true;
    this.runs.stop();
    for (const [id, running] of this.running) {
      running.controller.abort();
      void running.source.stop().catch((error: unknown) => console.warn("[trigger] Failed to stop:", error));
      this.running.delete(id);
    }
  }

  list(): Array<TriggerRecord> {
    const rows = this.deps.db
      .prepare("SELECT * FROM argos_triggers ORDER BY created_at DESC")
      .all() as Array<TriggerRow>;
    return rows.map((row) => this.toRecord(row));
  }

  upsert(input: TriggerUpsertInput): TriggerRecord {
    const now = Date.now();
    const existing = input.id ? this.getRow(input.id) : undefined;
    const definition = triggerDefinition(input.type);
    const config = validateTriggerConfig(input.type, input.config ?? {});
    const trust = input.trust ?? existing?.trust ?? "outside";
    if (definition.ownerOnly && trust !== "owner") {
      throw new Error(`${input.type} triggers run code on this machine and require owner trust.`);
    }
    const sessionId = input.sessionId ?? null;
    // A bound session already has its folder; these only shape new sessions.
    const projectDir = sessionId ? null : textOrNull(input.projectDir, existing?.project_dir);
    const worktreeBase = sessionId ? null : textOrNull(input.worktreeBase, existing?.worktree_base);
    if (projectDir) {
      assertProjectDir(projectDir);
    }
    if (worktreeBase && !projectDir) {
      throw new Error("A worktree per event needs a project folder: the git repository to branch from.");
    }
    const id = existing?.id ?? input.id ?? randomUUID();
    const secret =
      input.type === "webhook"
        ? existing?.type === "webhook" && existing.secret
          ? existing.secret
          : randomBytes(24).toString("hex")
        : null;
    const configJson = JSON.stringify(config);
    const configChanged = existing ? existing.config_json !== configJson : true;
    const when = input.when ?? parseJson<TriggerWhen>(existing?.when_json, {});
    const row: TriggerRow = {
      id,
      name: input.name.trim(),
      type: input.type,
      config_json: configJson,
      prompt: input.prompt,
      agent_id: input.agentId,
      session_id: sessionId,
      project_dir: projectDir,
      worktree_base: worktreeBase,
      max_concurrent: input.maxConcurrent === undefined ? (existing?.max_concurrent ?? null) : input.maxConcurrent,
      trust,
      enabled: input.enabled === false ? 0 : 1,
      secret,
      when_json: JSON.stringify(when ?? {}),
      last_run_at: existing?.last_run_at ?? null,
      last_event_at: existing?.last_event_at ?? null,
      last_error: existing?.last_error ?? null,
      state_json: configChanged ? "{}" : (existing?.state_json ?? "{}"),
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };
    // Restarting a source can replay output as new events, so a new limit alone must not do it.
    if (!existing || !sameExceptLimit(existing, row)) {
      this.stopInstance(id);
      this.stateCache.delete(id);
    }
    this.deps.db
      .prepare(
        `INSERT INTO argos_triggers
         (id, name, type, config_json, prompt, agent_id, session_id, project_dir, worktree_base, max_concurrent, trust, enabled, secret,
          when_json, last_run_at, last_event_at, last_error, state_json, created_at, updated_at)
         VALUES ($id, $name, $type, $config, $prompt, $agent, $session, $projectDir, $worktreeBase, $maxConcurrent, $trust, $enabled, $secret,
                 $when, $lastRun, $lastEvent, $lastError, $state, $created, $updated)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name, type = excluded.type, config_json = excluded.config_json,
           prompt = excluded.prompt, agent_id = excluded.agent_id, session_id = excluded.session_id,
           project_dir = excluded.project_dir, worktree_base = excluded.worktree_base,
           max_concurrent = excluded.max_concurrent,
           trust = excluded.trust, enabled = excluded.enabled, secret = excluded.secret,
           when_json = excluded.when_json, state_json = excluded.state_json,
           updated_at = excluded.updated_at`,
      )
      .run({
        id: row.id,
        name: row.name,
        type: row.type,
        config: row.config_json,
        prompt: row.prompt,
        agent: row.agent_id,
        session: row.session_id,
        projectDir: row.project_dir,
        worktreeBase: row.worktree_base,
        maxConcurrent: row.max_concurrent,
        trust: row.trust,
        enabled: row.enabled,
        secret: row.secret,
        when: row.when_json,
        lastRun: row.last_run_at,
        lastEvent: row.last_event_at,
        lastError: row.last_error,
        state: row.state_json,
        created: row.created_at,
        updated: row.updated_at,
      });
    this.publish(id);
    // A higher limit makes room right away.
    this.runs.pump(id);
    void this.reconcile();
    return this.toRecord(this.getRow(id)!);
  }

  remove(id: string): boolean {
    this.stopInstance(id);
    this.stateCache.delete(id);
    const result = this.deps.db.prepare("DELETE FROM argos_triggers WHERE id = ?").run(id);
    if (result.changes > 0) {
      this.runs.forget(id);
      this.publish(id);
    }
    return result.changes > 0;
  }

  toggle(id: string, enabled: boolean): TriggerRecord {
    const row = this.getRow(id);
    if (!row) {
      throw new Error(`Unknown trigger: ${id}`);
    }
    this.deps.db
      .prepare("UPDATE argos_triggers SET enabled = ?, updated_at = ? WHERE id = ?")
      .run(enabled ? 1 : 0, Date.now(), id);
    if (!enabled) {
      this.stopInstance(id);
    }
    this.publish(id);
    this.runs.pump(id);
    void this.reconcile();
    return this.toRecord(this.getRow(id)!);
  }

  async handleWebhook(id: string, request: Request): Promise<Response> {
    const row = this.getRow(id);
    if (!row || !row.enabled || row.type !== "webhook") {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    if (!this.running.has(id)) {
      await this.startTrigger(row);
    }
    const source = this.running.get(id)?.source;
    if (!source?.handleRequest) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    return source.handleRequest(request);
  }

  private async reconcile(): Promise<void> {
    if (this.stopped) {
      return;
    }
    if (this.reconciling) {
      this.reconcileQueued = true;
      return;
    }
    this.reconciling = true;
    try {
      const rows = this.deps.db.prepare("SELECT * FROM argos_triggers WHERE enabled = 1").all() as Array<TriggerRow>;
      const wanted = new Set(rows.map((row) => row.id));
      for (const id of this.running.keys()) {
        if (!wanted.has(id)) {
          this.stopInstance(id);
        }
      }
      for (const row of rows) {
        if (!this.running.has(row.id)) {
          await this.startTrigger(row);
        }
      }
    } finally {
      this.reconciling = false;
      if (this.reconcileQueued) {
        this.reconcileQueued = false;
        void this.reconcile();
      }
    }
  }

  private async startTrigger(staleRow: TriggerRow): Promise<void> {
    if (this.running.has(staleRow.id) || this.stopped) {
      return;
    }
    // Reconcile reads its rows up front; an edit or disable may have landed since.
    const row = this.getRow(staleRow.id);
    if (!row || !row.enabled) {
      return;
    }
    let definition;
    try {
      definition = triggerDefinition(row.type);
    } catch (error) {
      this.setStatus(row.id, { lastError: error instanceof Error ? error.message : String(error) });
      return;
    }
    if (definition.ownerOnly && row.trust !== "owner") {
      this.setStatus(row.id, { lastError: `${row.type} triggers require owner trust.` });
      return;
    }
    const config = parseJson<TriggerConfig>(row.config_json, {});
    const dataDir = path.join(this.deps.dataDir ?? process.cwd(), "triggers", row.id);
    mkdirSync(dataDir, { recursive: true });
    const controller = new AbortController();
    const context: TriggerSourceContext = {
      triggerId: row.id,
      triggerName: row.name,
      type: row.type,
      trust: row.trust,
      config,
      secret: row.secret,
      dataDir,
      signal: controller.signal,
      emit: (event) => {
        // A stopped or replaced instance must not start runs with its old config.
        return controller.signal.aborted || this.accept(row, event);
      },
      setStatus: (patch) => {
        if (!controller.signal.aborted) {
          this.setStatus(row.id, patch);
        }
      },
      log: (level, message) => {
        if (level === "warn" || level === "error") {
          console[level](`[trigger:${row.name}] ${message}`);
        }
      },
      state: this.stateFor(row.id, controller.signal),
    };
    let entry: { source: TriggerSource; controller: AbortController } | undefined;
    try {
      const source = definition.create(config, context);
      // Register before awaiting start so a concurrent edit, disable, or daemon stop can abort it.
      entry = { source, controller };
      this.running.set(row.id, entry);
      await source.start();
      if (controller.signal.aborted) {
        await source.stop();
        return;
      }
    } catch (error) {
      if (entry && this.running.get(row.id) === entry) {
        this.running.delete(row.id);
      }
      if (!controller.signal.aborted) {
        this.setStatus(row.id, { lastError: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  private stopInstance(id: string): void {
    const running = this.running.get(id);
    if (!running) {
      return;
    }
    running.controller.abort();
    void running.source.stop().catch((error: unknown) => console.warn("[trigger] Failed to stop:", error));
    this.running.delete(id);
  }

  /** Accepts an event and queues its run. False when the queue is full, so a webhook can tell its caller. */
  private accept(row: TriggerRow, event: TriggerEvent): boolean {
    const now = Date.now();
    const context = {
      payload: event.payload,
      event: event.type,
      source: row.name,
      type: row.type,
      ts: now,
      time: new Date(now).toISOString(),
    };
    if (!matchesWhen(context, parseJson<TriggerWhen>(row.when_json, {}))) {
      this.setStatus(row.id, { lastEventAt: now });
      return true;
    }
    // Before the dedupe check, which would otherwise refuse the sender's retry.
    if (this.runs.isFull(row.id)) {
      this.setStatus(row.id, {
        lastEventAt: now,
        lastError: `The queue is full (${MAX_QUEUED_RUNS} events waiting). New events are dropped until it moves.`,
      });
      return false;
    }
    if (event.dedupeKey && this.isDuplicate(row.id, event.dedupeKey)) {
      this.setStatus(row.id, { lastEventAt: now });
      return true;
    }
    const rendered = renderTemplate(row.prompt, context);
    const text = rendered.templated
      ? rendered.text
      : [
          row.prompt,
          "",
          `Trigger: ${row.name} (${row.type})`,
          `Event: ${event.type}`,
          "Payload:",
          JSON.stringify(event.payload, null, 2),
        ].join("\n");
    this.setStatus(row.id, { lastEventAt: now });
    this.runs.enqueue({
      trigger: row,
      label: describeEvent(event),
      text,
      target: {
        agentId: row.agent_id,
        sessionId: row.session_id,
        projectDir: row.project_dir,
        worktreeBase: row.worktree_base,
        trust: row.trust,
      },
    });
    return true;
  }

  private limitFor(id: string): number | null {
    const row = this.getRow(id);
    if (!row?.enabled) {
      return null;
    }
    // Runs in one chat share its turn, so they can only go one after another.
    return row.session_id ? 1 : (row.max_concurrent ?? Number.POSITIVE_INFINITY);
  }

  private isDuplicate(id: string, key: string): boolean {
    const state = this.stateFor(id);
    const now = Date.now();
    const pruned: Record<string, number> = {};
    for (const [entry, ts] of Object.entries(state.get<Record<string, number>>("dedupe") ?? {})) {
      if (now - ts < DEDUPE_TTL_MS) {
        pruned[entry] = ts;
      }
    }
    const duplicate = pruned[key] !== undefined;
    pruned[key] = now;
    state.set("dedupe", Object.fromEntries(Object.entries(pruned).slice(-DEDUPE_MAX)));
    return duplicate;
  }

  private setStatus(id: string, patch: { lastRunAt?: number; lastEventAt?: number; lastError?: string | null }): void {
    const sets: Array<string> = [];
    const values: Array<string | number | null> = [];
    if (patch.lastRunAt !== undefined) {
      sets.push("last_run_at = ?");
      values.push(patch.lastRunAt);
    }
    if (patch.lastEventAt !== undefined) {
      sets.push("last_event_at = ?");
      values.push(patch.lastEventAt);
    }
    if ("lastError" in patch) {
      sets.push("last_error = ?");
      values.push(patch.lastError ?? null);
    }
    if (sets.length === 0) {
      return;
    }
    sets.push("updated_at = ?");
    values.push(Date.now(), id);
    this.deps.db.prepare(`UPDATE argos_triggers SET ${sets.join(", ")} WHERE id = ?`).run(...values);
    this.publish(id);
  }

  private stateFor(id: string, signal?: AbortSignal): TriggerStateStore {
    let cache = this.stateCache.get(id);
    if (!cache) {
      cache = parseJson<Record<string, unknown>>(this.getRow(id)?.state_json, {});
      this.stateCache.set(id, cache);
    }
    const state = cache;
    const db = this.deps.db;
    return {
      get<T = unknown>(key: string) {
        return state[key] as T | undefined;
      },
      set(key: string, value: unknown) {
        // Writes from a stopped instance would overwrite the state of its replacement.
        if (signal?.aborted) {
          return;
        }
        state[key] = value;
        db.prepare("UPDATE argos_triggers SET state_json = ? WHERE id = ?").run(JSON.stringify(state), id);
      },
    };
  }

  private toRecord(row: TriggerRow): TriggerRecord {
    const webhookPath = row.type === "webhook" ? `/api/v1/hooks/${row.id}` : null;
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      config: parseJson<TriggerConfig>(row.config_json, {}),
      prompt: row.prompt,
      agentId: row.agent_id,
      sessionId: row.session_id,
      projectDir: row.project_dir,
      worktreeBase: row.worktree_base,
      maxConcurrent: row.max_concurrent,
      trust: row.trust,
      enabled: row.enabled === 1,
      webhookPath,
      webhookUrl: webhookPath && this.origin ? `${this.origin}${webhookPath}` : null,
      secret: row.secret,
      when: parseJson<TriggerWhen>(row.when_json, {}),
      lastRunAt: row.last_run_at,
      lastEventAt: row.last_event_at,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private getRow(id: string): TriggerRow | undefined {
    return this.deps.db.prepare("SELECT * FROM argos_triggers WHERE id = ?").get(id) as TriggerRow | undefined;
  }

  private publish(id: string): void {
    this.deps.eventPublisher.publish(triggersUpdatedEvent.name, { triggerId: id, version: Date.now() });
  }
}

function sameExceptLimit(before: TriggerRow, after: TriggerRow): boolean {
  const keys = Object.keys(after) as Array<keyof TriggerRow>;
  return keys.every((key) => key === "max_concurrent" || key === "updated_at" || before[key] === after[key]);
}

/** Undefined keeps the stored value; null or blank clears it. */
function textOrNull(input: string | null | undefined, stored: string | null | undefined): string | null {
  return input === undefined ? (stored ?? null) : input?.trim() || null;
}

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) {
    return fallback;
  }
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
