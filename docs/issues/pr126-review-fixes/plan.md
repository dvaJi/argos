# Plan

## Approach

All changes live in `apps/desktop/src/preload/index.ts`.

1. **Pending-connection slot** (`trackPendingConnection(active, run, onSettled?)`): a
   module-level `pendingBridgeConnection` plus a helper that registers an attempt as the
   hybrid bridge's pending connection when its machine is active, mirrors it into a
   never-rejecting promise (so `HybridBridge.invoke` only learns "settled" and keeps its
   own "Daemon bridge is not connected" error), and clears the slot in a `finally` only
   when the slot still holds that same promise. An optional `onSettled` runs in the same
   `finally` so the local in-flight guard keeps clearing on the same tick as before.
2. **Remote connector**: split `connectToRemoteWorkspace` into a sync wrapper that calls
   `trackPendingConnection(isActiveWorkspace(entry.id), connectRemoteBridge(...))` and the
   unchanged async body. The wrapper covers the whole attempt (credential fetch, connect,
   identity check); `throwOnFailure` rejections still propagate to the caller.
3. **Local connector**: guard the reuse, timeout (`setWsBridge(null)`) and install calls
   with `isActiveWorkspace(LOCAL_WORKSPACE_ID)`; route its attempt through
   `trackPendingConnection` with `onSettled` resetting `localDaemonConnectInFlight`,
   replacing the unconditional `setPendingBridgeConnection(null)`.
4. **Retry handler**: `reconnectActiveWorkspace()` connects the active machine (remote or
   local) instead of always calling `connectToLocalDaemon()`.

## Affected interfaces

`window.argos` preload surface is unchanged (same API, same return types). Internal
functions `connectToRemoteWorkspace` / `connectToLocalDaemon` keep their signatures.

## Data flow / compatibility

- Startup after a machine switch: preload installs the remote bridge, registers the
  attempt as pending; the first renderer `invoke` awaits it, then either proceeds
  (connected) or throws the existing "Daemon bridge is not connected" error.
- Local-first startup is unchanged: `pendingBridgeConnection` is set synchronously when
  the local attempt starts and cleared when it settles, as before.
- `connect()` resolves on open and rejects on error with no internal retry, so awaiting
  a pending remote attempt is bounded like the local port wait.

## Test strategy

`apps/desktop/test/main/preload/remoteMachineActivation.test.ts` (existing harness):
- active remote attempt is published as pending while connecting and cleared on settle;
- a background remote never takes the pending slot;
- a local attempt that finishes after switching to remote installs nothing;
- a local attempt whose port wait expires clears nothing after switching (fake timers);
- a settled local attempt does not clear the remote's pending slot;
- retry re-drives the active remote and never installs the local bridge.
`localDaemonConnectInFlight.test.ts` keeps passing unchanged. Then `format`, `lint`,
`knip`, `typecheck`, `test:main`.
