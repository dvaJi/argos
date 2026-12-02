# Plan

## Approach

1. **Session store subscriptions** (`packages/ui/src/stores/ui/session.ts`,
   `sessionIpc.ts`): restore `sessionIpc.ts` from `master` and re-bind it at module scope.
   Call it as `void bindSessionStoreIpc({...})` so the intentional side effect is explicit
   and no unused cleanup binding exists for knip / `noUnusedLocals` to flag (the renderer
   lives as long as its window). Restore the pieces the binding needs (`applySessionStatus`,
   `mapSessionStatus`, the `webContentsId` helper); leave the genuinely unused imports
   removed by the sweep (`pageRouterStore`, `messageStore`, `enabledAgents`, ...) removed.
2. **Pending-input subscription** (`pendingInput.ts`): re-add the
   `sessionClient.onPendingInputsChanged` handler that reloads the queue for the current
   session, again without the unused unsubscribe/dispose helpers.
3. **Browser-ready archive** (`.github/workflows/release.yml`): stage the tarball from a
   temp dir containing the full `packages/ui/dist` with `web/index.html` copied over the
   root `index.html`, and assert the staged root is the browser entry (`id="root"`).
   The installers already extract to `<install_dir>/web` and check for `index.html`.
4. **Release-matrix guard** (`apps/daemon/test/remoteMachineReleaseMatrix.test.ts`): add a
   test that fails if the staging step stops promoting `web/index.html` to the archive root.
5. **Picker subscriptions** (`ModelSelect.tsx`, `ModelChooser.tsx`): select `providers`,
   `providerOrder` and `providerTimestamps` with `useSelector(providerStore, ...)` and sort
   with `getSortedProvidersFrom(...)`, the pattern already used by `ComposerModelPicker`.
6. **Snapshot tiebreaker** (`turnSnapshotService.ts`): `latest()` orders by
   `created_at DESC, rowid DESC`, matching `prune()`. Add a deterministic test that inserts
   two snapshot rows with an identical `created_at` and asserts `state()` reports the later
   row.

## Affected interfaces

Renderer stores and two picker components; the release workflow; one daemon query. No
shared contracts, routes, events, or database schema change.

## Data flow / compatibility

- The daemon already publishes `sessions.updated`, `sessions.statusChanged` and
  `sessions.pendingInputsChanged`; the renderer simply listens again.
- The desktop shell keeps passing the full `packages/ui/dist` as `--web-root`, so its `/`
  still resolves to the Electron entry. Only the published archive changes layout.
- `rowid` increases monotonically with insert order, so ties resolve to the turn that began
  last. Existing rows are unaffected.

## Test strategy

- `apps/daemon/test/turnSnapshotService.test.ts`: new same-millisecond tie case.
- `apps/daemon/test/remoteMachineReleaseMatrix.test.ts`: archive root invariant.
- Existing suites: UI vitest, daemon `bun test`, `bun run knip`, `bun run lint`,
  `bun run typecheck`, `bun run format`.
- Manual on CI: the release step's own `grep` guard; Greptile re-review on push.
