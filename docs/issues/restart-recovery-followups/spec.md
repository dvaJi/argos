# Restart recovery follow-ups (orchestrator phase 4, deferred items)

## User need

Phase 4 (docs/issues/restart-recovery) deferred four items:

- **Pi workers were never unloaded.** Each Pi session keeps a worker process (a model
  session plus its tools) from its first turn until the daemon stops. A long-running
  daemon gathers one per session it ever used.
- **An interrupted turn always waited for the user.** After a restart the turn is marked
  `error`, and nothing resumes it, even when the user wants unattended work to carry on.
- **A generic effects outbox.**
- **Taking the undo snapshot off the send path.**

## Acceptance criteria

- **Worker cap and idle unloading** (`piWorkerPool.ts`):
  - an idle worker (no turn, no pending prompt, no MCP call in flight, no coordinator
    reservation) is unloaded after `PI_WORKER_IDLE_MS` (15 min). The check runs every
    minute;
  - spawning a worker beyond `PI_WORKER_CAP` (8) unloads the least recently used idle
    workers. The worker just requested is kept;
  - busy workers (a turn, an open prompt, or a compaction in progress) are never unloaded, so the cap can be exceeded while more than 8
    sessions run at once;
  - the next turn starts a new worker, which resumes from the saved Pi session file.
- **Opt-in auto-continue:**
  - with the daemon setting `autoContinueInterruptedTurns: true` (default off), each
    session interrupted by the restart gets one message asking it to continue. It is
    sent after MCP startup, alongside the boot drain;
  - the message is tagged with an `auto-continue:` command id. If the interrupted turn
    was itself an auto-continue, it is not continued again, so a turn that crashes the
    daemon cannot loop;
  - a failed send is logged and does not stop the other sessions;
  - restricted sessions (which run untrusted outside events) are never auto-continued;
  - there is no Settings UI for it yet; it is set in the daemon settings file.

## Decisions (not built)

- **Generic effects outbox: not built.** Each crash window it was meant to close already
  has its own durable answer:
  - queue drains: claim, deliver, delete, plus boot reconciliation;
  - command receipts: a pending sentinel plus tag recovery;
  - trigger fires and scheduled sends: they go through `sendOrQueue`, so a busy session
    persists them in the queue. A crash between receiving an event and queuing it is
    covered by the source's own retry, or by the next schedule;
  - titles and snapshots: they can be regenerated.

  Revisit this if a concrete effect turns out to be lost on a crash.
- **Undo snapshot stays on the send path.** `turnSnapshots.beginTurn` must capture the
  workspace before the agent can touch it. Running it in the background would race the
  agent's first edits and make undo wrong. It already logs and continues on failure.
