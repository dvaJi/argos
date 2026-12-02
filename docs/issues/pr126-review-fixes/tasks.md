# Tasks

- [x] 1. Add the pending-connection slot helper (`trackPendingConnection`) and route the
  active remote attempt through it - `preload/index.ts`
  Commit `6eb08c25`: `connectToRemoteWorkspace` is a sync wrapper that calls
  `trackPendingConnection(isActiveWorkspace(entry.id), connectRemoteBridge(...))`; the slot
  is a never-rejecting mirror cleared only while that attempt still owns it.
- [x] 2. Guard every local `setWsBridge` with `isActiveWorkspace(LOCAL_WORKSPACE_ID)` and
  clear the pending slot only when it is still the local attempt's
  Commit `6eb08c25`: reuse, timeout and install paths guarded; the local attempt goes
  through the same helper with `onSettled` resetting `localDaemonConnectInFlight` in the
  same `finally` as before (the existing in-flight test keeps its timing).
- [x] 3. Retry handler reconnects the active machine
  Commit `6eb08c25`: `reconnectActiveWorkspace()`; falls back to local only when no
  active machine is configured.
- [x] 4. Tests: pending slot for active remote, none for background remote, stale local
  install/timeout/clear, retry target - `remoteMachineActivation.test.ts`
  Commit `6eb08c25`: harness gains a deferred daemon port, a held remote connect and a
  bridge registry; six tests added. Against the PR's original preload five of them fail
  with the reported symptoms (`[remote, local]`, `[remote, null]`, no remote slot, retry
  to local); the sixth guards that background remotes never take the slot.
- [x] 5. Validate: format, lint, knip, typecheck, `test:main`
  `bun run format` clean; `bun run lint` (three guards + oxlint) clean; `knip` reports
  nothing for the touched files (the branch's backlog predates #125's sweep and gate);
  `typecheck:node` clean; preload suites 23/23; full `test:main` 1866 passed with the
  only failure the pre-existing `scheduledTasks` version assertion (see below).

## Pre-existing, out of scope

- `apps/desktop/test/main/presenter/scheduledTasks.test.ts` asserts
  `normalizeScheduledTasksConfig(undefined).version === 1`; master's schedules-v2 change
  returns `2`. Fails identically without this PR's changes; `test:main` is not a CI gate.
- `providerModelHelper` / `providerModelCapabilityMapping` tests flake under full-suite
  load (multi-second runs); they pass in isolation and in a second full run.
