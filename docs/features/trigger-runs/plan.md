# Trigger runs — plan

- `argos_trigger_runs` holds one row per accepted event and is also the queue. `TriggerRunQueue`
  (`apps/daemon/src/host/triggerRuns.ts`) owns it; `DaemonTriggerRuntime` keeps the sources, filters and dedupe.
- Status: `queued → starting → running ⇄ waiting → done | failed | cancelled`. Claiming a row is synchronous, so two
  events cannot take the same slot. The session and worktree are created when a run starts, not when it is queued.
- The end of a run comes from the orchestrator's `waitForSession`, which gains a callback for prompts so a run can show
  that it needs the user and keep its slot.
- A Pi turn whose model call fails still settles normally, so it was stored as an empty, finished answer. The worker
  now passes Pi's error on and the turn ends as failed; otherwise a run with a bad API key would show as done.
- `argos_triggers.max_concurrent` is nullable; null means no limit. New triggers made in Settings start at 3.
- Off triggers keep their queue but start nothing. Deleting a trigger deletes its queue and history.
- Restart: the queue is held until the boot drain. Runs that were active are followed again, so an auto-continued turn
  keeps its slot and an interrupted one is marked failed. A run with no session yet goes back to the queue.
- A run is marked failed half a second after its turn fails. Systemd stops the daemon and its agents together, and
  agents that died first would otherwise free places and lose the next events in a daemon about to exit.
- Changing only the limit does not restart the trigger's source, which could replay output as new events.
- Limits: 200 waiting events per trigger (then `503 queue_full`), 100 finished runs kept per trigger. The prompt text is
  erased when a run ends.
- Routes: `triggers.runs.list`, `triggers.runs.cancel`, `triggers.runs.clearQueue`. `triggers.updated` also fires on run
  changes.
- UI: `/triggers` in the main window, like `/usage`, because it opens chats. `TriggerRunsView` is presentational and has
  Storybook fixtures.

Tests: `apps/daemon/test/triggerRuns.test.ts` (Bun) and Storybook screenshots.
