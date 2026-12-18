# Plan

## Approach

1. Run `bun run fetch:acp-registry` to replace the bundled desktop snapshot
   (`registry.json` and `icons/*.svg`) with the current upstream registry, which no longer
   lists `agoragentic-acp` and therefore drops both the entry and its cached icon.
2. Add a regression test in
   `apps/desktop/test/main/presenter/configPresenter/bundledAcpRegistry.test.ts` asserting
   the manifest has no `agoragentic-acp` agent and the icons directory has no
   `agoragentic-acp.svg`.
3. Revert any incidental `bun.lock` version sync from `bun install` so the diff is limited
   to the registry snapshot, test, and spec docs.

## Affected interfaces

None at runtime. Only the committed built-in seed data changes; the refresh script,
`AcpRegistryService`, and `AcpLaunchSpecService` keep their existing behavior.

## Data flow / compatibility

On a fresh setup `AcpRegistryService.initialize` loads the refreshed built-in manifest, so
`listAgents()` and `getAgent("agoragentic-acp")` no longer expose the retired launcher.
Users with an existing cached registry refresh from upstream as before; manually
configured agents are untouched.

## Test strategy

- Target `apps/desktop/test/main/presenter/configPresenter/bundledAcpRegistry.test.ts` with
  vitest, covering structural snapshot invariants plus the new retired-entry guard.
- Run `bun run format` and `bun run check`.
