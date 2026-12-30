import { randomUUID } from "node:crypto";
import { sessionsStatusChangedEvent } from "@argos/shared-contracts";
import type { IEventPublisher } from "@argos/backend-core";
import { SessionBusyError } from "./sessionBusy";

/**
 * Per-key promise chain: work for one key runs one at a time, different keys
 * run concurrently. Entries remove themselves once their chain goes idle.
 */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.tails.set(key, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === tail) {
        this.tails.delete(key);
      }
    }
  }

  isLocked(key: string): boolean {
    return this.tails.has(key);
  }
}

/**
 * Lifecycle of one turn. `starting`: reserved, rows/worker being prepared.
 * `running`: the provider is producing output (status `generating`) or has a
 * prompt open for the user (status `blocked`).
 * `settling`: the final status is being written; the turn is removed after.
 */
export type TurnState = "starting" | "running" | "settling";

const TRANSITIONS: Record<TurnState, ReadonlyArray<TurnState>> = {
  starting: ["running", "settling"],
  running: ["settling"],
  settling: [],
};

export interface TurnHandle {
  readonly sessionId: string;
  readonly turnId: string;
}

interface TurnRecord {
  handle: TurnHandle;
  state: TurnState;
  /** A prompt (permission, question, form) is open. */
  waitingForUser: boolean;
  /** STOP or steer: this turn's settle must not drain the pending queue. */
  suppressDrain: boolean;
}

type SettledHandler = (sessionId: string) => void | Promise<void>;

export interface TurnCoordinatorDeps {
  sessionRepository: {
    setSessionStatus?(sessionId: string, status: "idle" | "generating" | "blocked" | "done" | "error"): unknown;
    isActiveSession?(sessionId: string): unknown;
  };
  eventPublisher: Pick<IEventPublisher, "publish">;
}

/** Thrown by `begin` once shutdown has started. */
export class DaemonShuttingDownError extends Error {
  readonly code = "DAEMON_SHUTTING_DOWN";

  constructor() {
    super("The daemon is shutting down; try again once it restarts.");
    this.name = "DaemonShuttingDownError";
  }
}

/**
 * Owns the turn lifecycle shared by the Pi and ACP ports: the busy
 * reservation, status writes, drain-on-settle, and STOP/steer drain
 * suppression. State is per turn, and every write is guarded by the turn's
 * handle, so a turn that was detached or replaced can never change the
 * session's status or drain its queue when it settles late.
 */
export class TurnCoordinator {
  private readonly turns = new Map<string, TurnRecord>();
  private readonly lock = new KeyedLock();
  private settledHandler: SettledHandler | null = null;
  private shuttingDown = false;

  constructor(private readonly deps: TurnCoordinatorDeps) {}

  /**
   * Runs after a turn settles (status written, turn removed). Must stay
   * fire-and-forget: it runs inside the settling turn, which a steer holding
   * the session lock may be waiting on. Awaiting a locked route here
   * (e.g. sendMessage) would deadlock until the steer's timeout.
   */
  setSettledHandler(handler: SettledHandler): void {
    this.settledHandler = handler;
  }

  /**
   * Called first on daemon shutdown. Stopping providers can make a running turn
   * settle; its drain would delete the next queued input and try to deliver it
   * to a dying daemon, losing it. From here on nothing drains and no turn starts,
   * so queued inputs stay in the table for the next boot.
   */
  beginShutdown(): void {
    this.shuttingDown = true;
  }

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  /** Reserves a turn. Synchronous so two concurrent senders cannot both pass. */
  begin(sessionId: string): TurnHandle {
    if (this.shuttingDown) {
      throw new DaemonShuttingDownError();
    }
    if (this.turns.has(sessionId)) {
      throw new SessionBusyError(sessionId);
    }
    const handle: TurnHandle = { sessionId, turnId: randomUUID() };
    this.turns.set(sessionId, { handle, state: "starting", waitingForUser: false, suppressDrain: false });
    return handle;
  }

  isBusy(sessionId: string): boolean {
    return this.turns.has(sessionId);
  }

  current(sessionId: string): TurnHandle | null {
    return this.turns.get(sessionId)?.handle ?? null;
  }

  state(sessionId: string): TurnState | null {
    return this.turns.get(sessionId)?.state ?? null;
  }

  isCurrent(handle: TurnHandle): boolean {
    return this.turns.get(handle.sessionId)?.handle === handle;
  }

  /** `starting → running`: persists and publishes `generating`. */
  async markRunning(handle: TurnHandle): Promise<void> {
    if (!this.transition(handle, "running")) {
      return;
    }
    await this.writeStatus(handle.sessionId, "generating", "generation-started");
  }

  /**
   * A prompt opened (`blocked`) or the last open one was answered (back to
   * `generating`). Ignored unless the turn is running, so a prompt closed by
   * STOP can't overwrite the final status.
   */
  async setWaitingForUser(handle: TurnHandle, waiting: boolean): Promise<void> {
    const record = this.turns.get(handle.sessionId);
    if (record?.handle !== handle || record.state !== "running" || record.waitingForUser === waiting) {
      return;
    }
    record.waitingForUser = waiting;
    await this.writeStatus(
      handle.sessionId,
      waiting ? "blocked" : "generating",
      waiting ? "waiting-for-user" : "user-answered",
    );
  }

  /** A start that failed before the provider ran: drop the reservation, no status write. */
  abandon(handle: TurnHandle): void {
    const record = this.turns.get(handle.sessionId);
    if (record?.handle === handle && record.state === "starting") {
      this.turns.delete(handle.sessionId);
    }
  }

  /**
   * Drops a turn without settling it (steer gave up waiting for it). Its late
   * settle then finds a different (or no) current turn and is ignored.
   */
  detach(handle: TurnHandle): void {
    if (this.isCurrent(handle)) {
      this.turns.delete(handle.sessionId);
    }
  }

  /** STOP/steer: the current turn's settle must not drain the pending queue. */
  suppressDrain(sessionId: string): void {
    const record = this.turns.get(sessionId);
    if (record) {
      record.suppressDrain = true;
    }
  }

  /**
   * Final transition. Writes `done`/`idle` (or `error`), publishes it, removes
   * the turn, then runs the settled handler for a successful turn unless its
   * drain was suppressed. A stale handle is ignored entirely.
   */
  async settle(handle: TurnHandle, outcome: { ok: true } | { ok: false; reason?: string }): Promise<void> {
    const record = this.turns.get(handle.sessionId);
    if (!record || record.handle !== handle || !this.transition(handle, "settling")) {
      return;
    }
    try {
      if (outcome.ok) {
        // `done` marks "finished but unseen"; a session the user is viewing stays idle.
        const isActive = await this.deps.sessionRepository.isActiveSession?.(handle.sessionId);
        await this.writeStatus(handle.sessionId, isActive ? "idle" : "done", "generation-completed");
      } else {
        await this.writeStatus(handle.sessionId, "error", outcome.reason ?? "generation-failed");
      }
    } finally {
      if (this.turns.get(handle.sessionId) === record) {
        this.turns.delete(handle.sessionId);
      }
    }
    // Only a successful turn drains: a failed one leaves queued work for the
    // user to resume, and STOP/steer suppress it explicitly.
    if (record.suppressDrain || !outcome.ok || this.shuttingDown) {
      return;
    }
    await this.settledHandler?.(handle.sessionId);
  }

  /**
   * Idempotent backstop for exit paths that skipped `settle` (e.g. a throw
   * while persisting the error). A no-op once the turn settled or was
   * replaced; otherwise settles it as failed so the session never stays busy.
   */
  async release(handle: TurnHandle): Promise<void> {
    const record = this.turns.get(handle.sessionId);
    if (!record || record.handle !== handle) {
      return;
    }
    if (record.state === "settling") {
      return;
    }
    if (record.state === "starting") {
      this.abandon(handle);
      return;
    }
    console.warn(`[turns] turn ${handle.turnId.slice(0, 8)} exited without settling; marking it failed`);
    await this.settle(handle, { ok: false, reason: "generation-failed" }).catch((error: unknown) =>
      console.error("[turns] release failed", error),
    );
  }

  /** A status write outside the lifecycle (e.g. a mid-turn compaction failure). */
  async reportStatus(sessionId: string, status: "error", reason: string): Promise<void> {
    await this.writeStatus(sessionId, status, reason);
  }

  /** Serializes turn-affecting calls (send, steer, cancel, respond) per session. */
  withSessionLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    return this.lock.run(sessionId, fn);
  }

  private transition(handle: TurnHandle, next: TurnState): boolean {
    const record = this.turns.get(handle.sessionId);
    if (!record || record.handle !== handle) {
      return false;
    }
    if (!TRANSITIONS[record.state].includes(next)) {
      console.warn(`[turns] ignored illegal transition ${record.state} → ${next} (turn ${handle.turnId.slice(0, 8)})`);
      return false;
    }
    record.state = next;
    return true;
  }

  private async writeStatus(
    sessionId: string,
    status: "idle" | "generating" | "blocked" | "done" | "error",
    reason: string,
  ): Promise<void> {
    await this.deps.sessionRepository.setSessionStatus?.(sessionId, status);
    this.deps.eventPublisher.publish(sessionsStatusChangedEvent.name, {
      sessionId,
      status,
      reason,
      version: 1,
    });
  }
}
