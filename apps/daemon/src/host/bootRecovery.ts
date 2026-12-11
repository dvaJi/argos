/**
 * Boot-time recovery from a crash or restart (docs/issues/restart-recovery).
 * Order matters:
 *   1. Claimed pending inputs are reconciled first: delivered ones are dropped,
 *      the rest return to the queue. The drain skips claimed rows, so an
 *      unreconciled one would stay stuck forever.
 *   2. Interrupted turns are finalized (`generating`/`blocked` → `error`).
 *   3. Once the queue sender and settle handler are wired, `drainQueuedAtBoot`
 *      runs each queue, except for sessions whose turn was just interrupted:
 *      like a failed turn, those wait for the user's next send.
 */
export interface BootRecoveryRepository {
  reconcileClaimedInputs(): { delivered: number; restored: number };
  recoverInterruptedTurns(): Promise<Array<string>>;
  listSessionsWithPendingInputs(): Array<string>;
}

export interface BootRecoveryResult {
  interrupted: Array<string>;
  reconciled: { delivered: number; restored: number };
}

export async function recoverAtBoot(repo: BootRecoveryRepository): Promise<BootRecoveryResult> {
  const reconciled = repo.reconcileClaimedInputs();
  const interrupted = await repo.recoverInterruptedTurns();
  return { interrupted, reconciled };
}

/** Starts each idle queue; returns the drained session ids. */
export function drainQueuedAtBoot(
  repo: Pick<BootRecoveryRepository, "listSessionsWithPendingInputs">,
  interrupted: Array<string>,
  drain: (sessionId: string) => void,
): Array<string> {
  const skip = new Set(interrupted);
  const drained = repo.listSessionsWithPendingInputs().filter((sessionId) => !skip.has(sessionId));
  for (const sessionId of drained) {
    drain(sessionId);
  }
  return drained;
}
