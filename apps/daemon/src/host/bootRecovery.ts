import { randomUUID } from "node:crypto";
import type { SendMessageInput } from "@argos/shared/types/agent-interface";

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
 *   4. Opt-in (`autoContinueInterruptedTurns`): `autoContinueAtBoot` sends each
 *      interrupted session one "continue" message. A turn that was itself an
 *      auto-continue is not continued again, so a turn that crashes the daemon
 *      cannot loop.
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

/** Daemon setting (boolean, default off) that turns on `autoContinueAtBoot`. */
export const AUTO_CONTINUE_SETTING = "autoContinueInterruptedTurns";
/** Command-id prefix that marks an auto-continue message (the loop guard). */
const AUTO_CONTINUE_TAG = "auto-continue:";
const AUTO_CONTINUE_PROMPT =
  "The previous run was interrupted by an Argos restart. Continue where you left off; check what was already done before repeating any step.";

/** Sends each interrupted session one continue message; returns the continued ids. */
export async function autoContinueAtBoot(
  repo: { lastUserCommandId(sessionId: string): string | null; getRestricted(sessionId: string): Promise<boolean> },
  interrupted: Array<string>,
  send: (sessionId: string, input: SendMessageInput) => Promise<unknown>,
): Promise<Array<string>> {
  const continued: Array<string> = [];
  for (const sessionId of interrupted) {
    if (repo.lastUserCommandId(sessionId)?.startsWith(AUTO_CONTINUE_TAG)) {
      console.warn(`[boot] Not auto-continuing ${sessionId}: its interrupted turn was already an auto-continue.`);
      continue;
    }
    // Restricted sessions run untrusted outside events; resuming their work
    // unattended, as the owner, is exactly what restriction is there to stop.
    if (await repo.getRestricted(sessionId)) {
      console.warn(`[boot] Not auto-continuing ${sessionId}: the session is restricted (outside events).`);
      continue;
    }
    try {
      await send(sessionId, {
        text: AUTO_CONTINUE_PROMPT,
        provenance: { trust: "owner", runKind: "user" },
        delivery: { commandId: `${AUTO_CONTINUE_TAG}${randomUUID()}` },
      });
      continued.push(sessionId);
    } catch (error) {
      console.warn(`[boot] Auto-continue failed for ${sessionId}:`, error);
    }
  }
  return continued;
}
