# PR #126 review fixes

## User need

PR #126 (remote machine switching, sidebar sync, browser pairing links) received two
Greptile P1 findings on `apps/desktop/src/preload/index.ts`. The PR made every window
follow the active machine, but the local-daemon connector was left unguarded and the
remote connector never published its in-flight attempt, so startup can race the remote
connection and a stale local attempt can take routing back.

## Goal

- Startup UI calls wait for the active remote connection the same way they already wait
  for the local daemon, so a machine that needs setup opens `/welcome`, not chat.
- A local connect that is still waiting for a daemon port never installs or clears the
  route bridge once another machine is active, and never drops the newer machine's wait.
- The manual "retry connection" path reconnects the active machine instead of always
  the local daemon.

## Acceptance criteria

1. `connectToRemoteWorkspace()` registers its attempt as the hybrid bridge's pending
   connection when (and only when) that machine is active; the slot is cleared once the
   attempt settles and never rejects.
2. Every `setWsBridge(...)` in `connectToLocalDaemon()` (reuse, timeout, install) is
   guarded by `isActiveWorkspace(LOCAL_WORKSPACE_ID)`.
3. A local attempt that settles after the active machine changed does not clear the
   pending connection owned by the newer attempt.
4. The retry handler re-drives the active machine.
5. Preload tests cover 1-4; `format`, `lint`, `knip`, `typecheck`, desktop `test:main`
   and the PR's existing tests pass.

## Constraints

- Preload-only (`apps/desktop/src/preload/index.ts`); `HybridBridge`, the UI startup
  gate, contracts, and the workspace config format are unchanged.
- Keep the existing dedupe semantics (`localDaemonConnectInFlight`, `applyInFlight`).
- Background connections to saved, non-active machines must keep taking no routing and
  no pending slot.

## Non-goals

- Changing `useEnsureStartupWelcomeState`'s unlock-on-error behaviour (unlocking with the
  connection banner is intentional for an unreachable machine).
- Revisit `applyActiveWorkspace`'s in-flight sharing or the config watcher.

## Review triage

| Finding | Verdict | Action |
| --- | --- | --- |
| P1 Remote setup can get skipped | Valid: `invoke()` only waits when `pendingBridgeConnection` is set, and only the local connector set it; after the switch reload the remote bridge is installed but not yet connected, so `getSetting("init_complete")` throws and the gate unlocks without the onboarding check | Track the active remote attempt |
| P1 An old local connection wins | Valid: the PR guarded `connectToRemoteWorkspace` with `isActiveWorkspace` but left `connectToLocalDaemon`'s three `setWsBridge` calls and its unconditional pending clear unguarded | Guard local installs/clears, identity-guard the slot, retry the active machine |
| CodeRabbit / React Doctor | No findings (CI green, score 93/100) | None |

## Open questions

None.
