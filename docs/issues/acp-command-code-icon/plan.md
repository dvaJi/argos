# Plan

## Implementation approach

1. `apps/daemon/src/host/daemonAcpConfig.ts`:
   - `DaemonAcpConfigDeps` gains `appPath?: () => string`, forwarded into
     `AcpRegistryService` options.
   - Export `resolveDaemonAppRoot(): string | null` — first existing candidate among
     `dirname(process.execPath)` (compiled: resources copied next to the binary) and
     `<repo>/apps/desktop` (dev: `apps/daemon/src/host` → `apps/desktop`), validated by
     `resources/acp-registry` existing.
2. `apps/daemon/src/host/daemonConfigPresenter.ts` — pass
   `appPath: () => resolveDaemonAppRoot()` (when non-null) into `DaemonAcpConfig`.
3. `apps/daemon/build.mjs` — copy `apps/desktop/resources/acp-registry` →
   `<dist>/resources/acp-registry` (registry.json + icons). Throw when the source is
   missing (packaged daemons would lose the bundled seed + icons).
4. `apps/daemon/test/piAcpIconResolution.test.ts` (new):
   - The real bundled `command-code.svg` exists; an `AcpRegistryService` with
     `appPath` → `apps/desktop` returns SVG markup for `command-code` (regression guard
     against icon deletion + root-contract drift).
   - `DaemonAcpConfig` with a fixture `appPath` (temp dir with a copied icon) exposes
     non-null markup through `getAcpRegistryIconMarkup` (guards the deps pass-through).

## Affected interfaces

- `DaemonAcpConfigDeps` (+optional `appPath`); no desktop/UI changes; build output gains
  `resources/acp-registry/`.

## Data flow

Unchanged at runtime: UI → desktop route → daemon route → `AcpRegistryService`
(cache → built-in roots). The fix only gives the service a root that actually contains
the bundled icons.

## Compatibility

- Additive; packaged daemon builds now ship `resources/acp-registry/` (also restores the
  bundled seed manifest for offline first runs).

## Test strategy

- New daemon tests as above; `bun test` (daemon), `bun run check`, `bun run format`.
