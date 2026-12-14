# Plan

## Implementation approach (typed-route stack, bottom-up)

1. **Contracts** — `packages/shared-contracts/src/routes/pi-packages.routes.ts`:
   - `PiPackageUpdateInfoSchema`: `{ source, name, installedSpec, latestVersion,
     updateAvailable, pinned, supported, registryUrl }`.
   - `piPackagesCheckUpdatesRoute` (input `{ agentId }` → `{ updates: [...] }`).
   - `piPackagesChangelogRoute` (input `{ name }` → `{ name, changelog, url, truncated }`).
   - `piPackagesUpdateRoute` (input `{ agentId, source }` → `{ packages }`, same shape as
     install/remove).
   - Import + register all three in `routes.ts` next to the existing piPackages routes.
2. **Daemon manager** — `apps/daemon/src/host/piAgentProfileManager.ts`:
   - `parseNpmSpec(source)` → `{ name, spec, pinned } | null` (scoped names, versions,
     dist-tags, ranges; null for git/URL/file sources).
   - `compareSemver(a, b)` for update detection (prerelease < release).
   - `checkPackageUpdates(agentId)` — packument `GET https://registry.npmjs.org/<encoded
     name>` per installed source, 10s timeout.
   - `updatePackage(agentId, source)` — rewrite the entry's source to `name@latest`,
     preserving object payload fields; keeps list order.
   - `fetchPackageChangelog(name)` — packument → repository URL → GitHub releases API
     (top 10, markdown bodies) → fallback raw `CHANGELOG.md` @ HEAD → fallback unpkg
     `CHANGELOG.md`; 48 KB cap + `truncated` flag; descriptive error when all fail.
3. **Dispatcher** — `apps/daemon/src/dispatch/daemonDispatcher.ts`: wire the three
   routes to the manager (changelog has no agentId).
4. **Typed client** — `packages/ui/api/PiPackageClient.ts`: `checkUpdates`, `update`,
   `changelog`.
5. **Settings panel** — `packages/ui/settings/components/PiPackagesPanel.tsx`: a Check
   updates action; per-package `vA → vB` badge + Update button; per-package Changelog
   button opening a Dialog with a ScrollArea (monospace, pre-wrap) changelog.

## Affected interfaces

- New route contracts in `ARGOS_ROUTE_CATALOG` (route-catalog guard: import + register).
- `PiAgentProfileManager` public surface (+3 methods); dispatcher + bridge clients.
- No changes to existing routes or the settings file schema (sources stay npm specs).

## Data flow

Panel → bridge → dispatcher → manager → npm registry / GitHub / unpkg. Update rewrites
the profile `settings.json` packages entry (existing sync writer); the Pi runtime picks
up the new spec on next agent session.

## Compatibility

- Additive routes only; existing list/search/install/remove/trust unchanged.
- Unpinned sources keep floating unless the user explicitly presses Update (which pins
  `name@latest`).

## Test strategy

- Daemon unit tests (`bun test`, mocked `globalThis.fetch`): spec parsing matrix, update
  detection (pinned older/equal/newer, unpinned, unsupported git source), update
  application preserving object payloads, changelog assembly from releases, raw-file
  fallback, error when no source found.
- `bun run check`, `lint:route-catalog`, `lint:sdd`, `bun run format`; desktop main
  vitest subset for the touched UI-adjacent stack (client compiles via typecheck).
