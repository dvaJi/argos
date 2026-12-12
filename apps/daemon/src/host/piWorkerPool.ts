/**
 * Which Pi workers to unload (docs/issues/restart-recovery-followups). Each worker is a
 * process holding a model session; a new one resumes from the saved Pi session
 * file, so unloading an idle worker only costs a cold start on the next turn.
 */

/** Most Pi worker processes kept at once. Busy workers are never unloaded, so this can be exceeded. */
export const PI_WORKER_CAP = 8;
/** Unload a worker after this long without a turn. */
export const PI_WORKER_IDLE_MS = 15 * 60 * 1000;

export interface PoolWorker {
  sessionId: string;
  /** A turn is running or a prompt or MCP call is waiting on it. */
  busy: boolean;
  lastUsedAt: number;
}

export function selectWorkersToEvict(
  workers: ReadonlyArray<PoolWorker>,
  options: { cap: number; idleMs: number; now: number; keep?: string },
): Array<string> {
  const idle = workers
    .filter((worker) => !worker.busy && worker.sessionId !== options.keep)
    .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
  const evict = new Set<string>();
  for (const worker of idle) {
    if (options.now - worker.lastUsedAt >= options.idleMs) {
      evict.add(worker.sessionId);
    }
  }
  let excess = workers.length - evict.size - options.cap;
  for (const worker of idle) {
    if (excess <= 0) {
      break;
    }
    if (!evict.has(worker.sessionId)) {
      evict.add(worker.sessionId);
      excess -= 1;
    }
  }
  return [...evict];
}
