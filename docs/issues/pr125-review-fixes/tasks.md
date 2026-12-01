# Tasks

- [x] 1. Session store: restore `sessionIpc.ts` and re-bind the `sessions.updated` /
  `sessions.statusChanged` subscriptions without an unused cleanup binding - `session.ts`
  Commit `26efb339`: `void bindSessionStoreIpc({...})` at module scope, `applySessionStatus`
  and `mapSessionStatus` (re-exported) restored; genuinely unused imports stay removed.
- [x] 2. Pending inputs: restore the `onPendingInputsChanged` reload - `pendingInput.ts`
  Commit `26efb339`: `void sessionClient.onPendingInputsChanged(...)` reloads the open
  session's queue; no unsubscribe/dispose helpers re-introduced.
- [x] 3. Release: stage `argos-web.tar.gz` with the browser entry as its root page and
  assert it - `release.yml`, `remoteMachineReleaseMatrix.test.ts`
  Commit `d8636d81`: archive staged from a temp dir with `web/index.html` promoted to the
  root and `cmp`-checked; release-matrix test pins the invariant.
- [x] 4. Pickers: subscribe `ModelSelect` / `ModelChooser` to provider state
  Commit `d6d5cfcd`: targeted `useSelector(providerStore, ...)` on `providers`,
  `providerOrder`, `providerTimestamps` + `getSortedProvidersFrom`.
- [x] 5. Daemon: break `created_at` ties in `latest()` with `rowid DESC` and add the
  same-millisecond test - `turnSnapshotService.ts`
  Commit `535f0757`: tiebreaker added; new test reproduces the CI failure without the fix
  (`Expected "user-7" / Received "user-6"`) and passes with it.
- [x] 6. Validate: format, lint, knip, typecheck, UI vitest, daemon `bun test`
  `bun run format` / `format:check` clean (no unrelated churn), `bun run lint` (three
  guards + oxlint `--deny-warnings`) clean, `bun run knip` exit 0, `bun run typecheck`
  clean, `packages/ui` vitest 111 passed (20 files), `apps/daemon` `bun test` 604 passed.
  End to end: the staged archive extracted next to `argos-daemon.exe`, started with
  `--web`, serves the browser bootstrap (`#root`, `/assets/web-*.js`) at `/` and
  `/pair?token=...`; the previous archive layout fails the same check.
