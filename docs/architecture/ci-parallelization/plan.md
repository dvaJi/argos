# Plan

## Implementation approach

1. `setup-build`: remove the Bun package cache; on Windows keep Bun's cache and temp on
   the workspace drive; skip install scripts on Windows arm64, where they compile an
   unused Node build of `classic-level`; restore runtimes before the install, keyed by
   `scripts/installRuntime.ts`; cache the compiled `classic-level` binding.
2. `prcheck.yml`: split `build-check` into `static`, `build` and `daemon` jobs. `static`
   runs its read-only checks as background processes and reports each one's log.
3. `release.yml`: validate the tag's ancestry with the compare API inside `resolve-tag`,
   start platform builds right after it, and make `release` depend on `preflight`.
4. `build.yml`: run the platform builds beside `preflight`.
5. `build.yml` and `release.yml`: build desktop and daemon in one turbo invocation, and
   apply the Linux `ELECTRON_BUILDER_COMPRESSION_LEVEL` to macOS (it gains nothing on
   Windows).
6. `WebSocketBridge.invoke`: throw when the bridge is closed.

## Affected interfaces

- `setup-build` inputs are unchanged; `electron-cache` now covers all packaging caches.
- The `build-check` check is replaced by `static`, `build` and `daemon`. The `master`
  ruleset requires no status checks, so nothing needs updating there.

## Data flow

`build.yml` on `master` fills the Electron, runtime and `classic-level` caches; every
other ref only reads them. Turbo results keep going through the remote cache, so
platform builds reuse preflight's output when it finishes first and build it otherwise.

## Compatibility

- `@electron/rebuild` checks its `.forge-meta` marker (platform, arch, ABI) before
  reusing a restored binding, and the cache key hashes the installed `classic-level` and
  `electron` manifests.
- Installs now depend on the npm registry being reachable. `bun.lock` pins integrity
  hashes, so the installed contents do not change.
- A failing preflight no longer stops the platform builds early, only the release.

## Test strategy

- Unit tests for requests on a closed and on a revoked bridge.
- Run the packaging matrix with cold and with warm caches on a temporary branch, and
  compare job times and installer sizes with v0.14.0.
- `remoteMachineReleaseMatrix.test.ts` covers the release workflow's staging steps.
