# Restart recovery (orchestrator phase 4)

## User need

Boot recovery already exists (docs/issues/daemon-recover-interrupted-turns): sessions left
`generating` move to `error` and keep their partial reply. A daemon restart or crash still
went wrong in several ways:

- **Queued messages were lost on a restart.** Stopping providers on SIGTERM can settle a
  running turn as successful. Its drain deleted the next queued input and tried to send it
  to a daemon that was shutting down, so the input was gone.
- **Queued messages were stranded after a restart.** The queue only drains when a turn
  settles, so inputs queued before the restart waited for a turn that never came.
- **A crash mid-delivery lost the input.** A queued input was deleted before it was sent.
- **A crash mid-command duplicated a retried send.** The command receipt was written only
  after the send finished.
- **Only `generating` was recovered.** `blocked` (waiting on the user) is just as dead.
- **Mobile showed a dead prompt as "answered".**
- **Queued trigger events lost their provenance when drained.** The payload was read back
  as text and files only, so an untrusted event became trusted.
- **Desktop on Windows never shut the daemon down gracefully.** `kill()` terminates the
  process outright, so agent and MCP processes were orphaned. If the desktop app crashed,
  the daemon itself was orphaned.
- **A crashed daemon left agent processes running** (Linux and macOS without systemd).

## Acceptance criteria

- **Shutdown gate.** Shutdown (signal, self-update restart, parent request, or `close()`)
  first sets a gate on the turn coordinator. After that no turn starts
  (`DaemonShuttingDownError`) and no settle drains, so queued inputs stay for the next boot.
- **Claim, deliver, delete.** A pending input is claimed (hidden from the queue and the
  drain), delivered with its id as a delivery tag on the user message's metadata, and
  deleted once delivered. A failed delivery whose user message was already written is
  deleted rather than sent again. Any other failure goes back to the front of its lane.
- **Boot reconciliation, before anything drains.** Claimed rows whose user message exists
  are deleted; the rest return to the queue. Then interrupted turns are recovered
  (`generating` and `blocked`), and recovered prompt blocks get `extra.needsUserAction = false`.
- **Boot drain.** Once MCP startup and plugin setup have finished, every session with
  queued inputs is drained, except sessions whose turn was just interrupted. That keeps the
  rule that a failed turn does not drain: the user's next send drains it. Waiting matters
  because a Pi turn builds its tool list from the servers running when it starts. MCP startup
  has no overall timeout, so the drain waits at most 60s (`BOOT_DRAIN_MCP_WAIT_MS`).
- **Crash-safe receipts.** A command receipt is written as pending before the command runs.
  `chat.sendMessage` and `sessions.queuePendingInput` tag their send with the command id. A
  retry that finds a pending receipt from a dead daemon returns the result recovered from
  the tagged user message or queued input, and runs the command only if neither exists.
- **Payload round trip.** Queued payloads read back through the same normalization as on
  write, keeping provenance and delivery tags.
- **Parent control.** The desktop sidecar runs with stdin piped and
  `ARGOS_PARENT_CONTROL=stdin`. To stop, desktop writes `shutdown` and waits up to 8s
  (SIGTERM too, except on Windows) before killing. The daemon also shuts down gracefully
  when that pipe closes, so a crashed desktop no longer orphans it.
- **Orphan sweep.** The daemon records its pid, start time and a 30s heartbeat in
  `daemon-process.json`, and removes the record on a clean shutdown. At boot, a leftover
  record means a crash. Processes that are children of the old pid (Windows) or in its
  process group (POSIX), and that started while it was alive, are stopped. Nothing is swept
  if the recorded daemon is still running.
- **Mobile.** A prompt whose block is `error` shows as expired.

## Limits

- On Windows, Bun already ends a dead daemon's non-detached children (they share its job
  object), so the sweep there only matters for processes that escaped it.
- On POSIX, a daemon that does not lead its own process group (the desktop sidecar on
  macOS or Linux) cannot be swept by group. Its children are covered by the graceful parent
  control instead, and by systemd's `KillMode=control-group` on servers.
- A user message whose metadata is not valid JSON (legacy rows) is never matched as a
  delivery tag. Such rows predate the tags anyway.

## Deferred

The generic effects outbox, auto-continuing interrupted turns, and a cap on Pi workers from
the original plan are deferred. The restart losses above did not need them.
