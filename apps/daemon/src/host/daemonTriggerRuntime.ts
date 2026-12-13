import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import path from "node:path";
import type { Database as BunDatabase } from "bun:sqlite";
import type { IEventPublisher, ProviderExecutionPort } from "@argos/backend-core";
import type { CreateSessionInput, SendMessageInput } from "@argos/shared/types/agent-interface";
import type {
  TriggerConfig,
  TriggerRecord,
  TriggerTrust,
  TriggerType,
  TriggerUpsertInput,
  TriggerWhen,
} from "@argos/shared/triggers";
import { triggersUpdatedEvent } from "@argos/shared-contracts/events/triggers.events";
import { triggerDefinition, validateTriggerConfig } from "./triggers/registry";
import type { TriggerEvent, TriggerSource, TriggerSourceContext, TriggerStateStore } from "./triggers/types";
import { matchesWhen, renderTemplate } from "./triggers/util";
import type { AgentModel } from "./agentModel";
import { RESTRICTED_ACP_ERROR } from "./agentModel";
import { sendOrQueue } from "./sessionBusy";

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
  resumePendingQueue?(sessionId: string): Promise<void>;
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
  /** Worktrees are created one at a time: parallel git fetches in one repository fight over ref locks. */
  private worktreeQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly deps: {
      db: BunDatabase;
      eventPublisher: Pick<IEventPublisher, "publish">;
      sessionRepository: TriggerSessionPort;
      providerExecutionPort: Pick<ProviderExecutionPort, "sendMessage" | "getActiveGeneration">;
      resolveAgentModel(agentId: string): Promise<AgentModel>;
      workspace: TriggerWorkspacePort;
      dataDir?: string;
    },
  ) {
    this.ensureSchema();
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
      ["state_json", "TEXT NOT NULL DEFAULT '{}'"],
    ] as Array<[string, string]>) {
      if (!columns.has(name)) {
        this.deps.db.exec(`ALTER TABLE argos_triggers ADD COLUMN ${name} ${ddl}`);
      }
    }
  }

  start(): void {
    this.stopped = false;
    void this.reconcile();
  }

  setOrigin(origin: string): void {
    this.origin = origin.replace(/\/+$/, "");
  }

  stop(): void {
    this.stopped = true;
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
    this.stopInstance(id);
    this.stateCache.delete(id);
    this.deps.db
      .prepare(
        `INSERT INTO argos_triggers
         (id, name, type, config_json, prompt, agent_id, session_id, project_dir, worktree_base, trust, enabled, secret,
          when_json, last_run_at, last_event_at, last_error, state_json, created_at, updated_at)
         VALUES ($id, $name, $type, $config, $prompt, $agent, $session, $projectDir, $worktreeBase, $trust, $enabled, $secret,
                 $when, $lastRun, $lastEvent, $lastError, $state, $created, $updated)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name, type = excluded.type, config_json = excluded.config_json,
           prompt = excluded.prompt, agent_id = excluded.agent_id, session_id = excluded.session_id,
           project_dir = excluded.project_dir, worktree_base = excluded.worktree_base,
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
    void this.reconcile();
    return this.toRecord(this.getRow(id)!);
  }

  remove(id: string): boolean {
    this.stopInstance(id);
    this.stateCache.delete(id);
    const result = this.deps.db.prepare("DELETE FROM argos_triggers WHERE id = ?").run(id);
    if (result.changes > 0) {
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
        if (!controller.signal.aborted) {
          void this.run(row, event);
        }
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

  private async run(row: TriggerRow, event: TriggerEvent): Promise<void> {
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
      return;
    }
    if (event.dedupeKey && this.isDuplicate(row.id, event.dedupeKey)) {
      this.setStatus(row.id, { lastEventAt: now });
      return;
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
    try {
      let sessionId = row.session_id;
      if (sessionId) {
        if (row.trust === "outside") {
          // Checked before restricting: that flag is permanent and would lock the user out of the session.
          const session = await this.deps.sessionRepository.get(sessionId);
          if (session?.providerId === "acp") {
            throw new Error(RESTRICTED_ACP_ERROR);
          }
          await this.deps.sessionRepository.setRestricted?.(sessionId, true);
        }
      } else {
        const { providerId, modelId } = await this.deps.resolveAgentModel(row.agent_id);
        if (row.trust === "outside" && providerId === "acp") {
          throw new Error(RESTRICTED_ACP_ERROR);
        }
        const projectDir = await this.prepareProjectDir(row);
        const input: CreateSessionInput = {
          agentId: row.agent_id,
          message: "",
          providerId,
          modelId,
          ...(projectDir && { projectDir }),
          restricted: row.trust === "outside",
        };
        const session = await this.deps.sessionRepository.create(input, -1);
        sessionId = session.id;
      }
      // Queued inputs keep their provenance so an outside event stays untrusted.
      await sendOrQueue(this.deps, sessionId, {
        text,
        provenance: {
          trust: row.trust === "outside" ? "untrusted" : "owner",
          runKind: "event",
        },
      });
      this.setStatus(row.id, { lastRunAt: Date.now(), lastEventAt: now, lastError: null });
    } catch (error) {
      this.setStatus(row.id, {
        lastRunAt: Date.now(),
        lastError: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** The folder a new session opens: the trigger's project, or a fresh worktree of it. */
  private async prepareProjectDir(row: TriggerRow): Promise<string | null> {
    const { project_dir: projectDir, worktree_base: baseBranch } = row;
    if (!projectDir) {
      return null;
    }
    assertProjectDir(projectDir);
    if (!baseBranch) {
      return projectDir;
    }
    const { workspace } = this.deps;
    const created = this.worktreeQueue.then(async () => {
      await workspace.registerWorkspace(projectDir);
      return await workspace.createGitWorktree({ workspacePath: projectDir, baseBranch, fromRemote: true });
    });
    this.worktreeQueue = created.catch(() => undefined);
    return (await created).worktreePath;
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

/** Undefined keeps the stored value; null or blank clears it. */
function textOrNull(input: string | null | undefined, stored: string | null | undefined): string | null {
  return input === undefined ? (stored ?? null) : input?.trim() || null;
}

function assertProjectDir(projectDir: string): void {
  if (!path.isAbsolute(projectDir) || !statSync(projectDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`The project folder must be an existing absolute path on the daemon machine: ${projectDir}`);
  }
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
