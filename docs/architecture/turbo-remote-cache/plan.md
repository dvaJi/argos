# Plan

## Implementation approach

1. `.github/actions/setup-build/action.yml`: delete the two `Restore Turbo
   local-cache fallback` steps (master-save and read-only variants) and update the
   description/comment so it only claims bun + Electron caches.
2. `docs/guides/turbo-remote-cache.md` (new): infra map (Coolify TurboCache service in
   the Infra project, `ghcr.io/brunojppb/turbo-cache-server`, Cloudflare R2 bucket
   `aipurrjects-turbo-cache`), the no-port public URL and why `:8000` is not
   reachable through Cloudflare, GitHub wiring (`TURBO_API`/`TURBO_TOKEN` secrets,
   `TURBO_TEAM=argos` variable), local dev setup, verify command, troubleshooting.
3. `docs/release-flow.md`: rewrite the CI guardrails cache bullet to name the remote
   cache and keep the master-only rules for the remaining GH caches; drop the
   `release-ci-speedup` link.
4. Delete `docs/architecture/release-ci-speedup/` (its exit criteria are met; facts
   live in release-flow.md and the guide now).
5. `docs/README.md`: add the guide to Required Reading.
6. GitHub settings: `gh variable delete TURBO_API` on `dvaJi/argos`.

## Affected interfaces

- `.github/actions/setup-build` composite action consumed by `prcheck.yml`,
  `build.yml`, `release.yml`, `windows-arm64-e2e.yml`. No input changes; callers need
  no edits. `build.yml`'s path filter already includes `.github/actions/setup-build/**`
  so the cache warmer refills the remaining caches after this lands.
- Documentation surface only otherwise.

## Data flow

Turbo reads `TURBO_API`/`TURBO_TOKEN`/`TURBO_TEAM` from the workflow env (already
present in all four workflows), fetches/stores task results on the TurboCache server,
which persists them as `argos/<hash>` objects in the R2 bucket. GitHub actions/cache
continues to handle bun install, Electron and electron-builder caches with master-only
writes.

## Compatibility

- PR and tag runs lose the `.turbo` restore but keep remote-cache access, so turbo
  tasks stay cached. A Coolify/R2 outage now means turbo recomputes instead of
  falling back to the GH cache; bun/Electron caches are unaffected.
- Frees roughly 200 MB of the 10 GB GitHub cache quota per the measured numbers in
  the deleted spec.

## Test strategy

- YAML-parse every touched workflow/action file.
- `bun run format`, `bun run check`, plus `lint:sdd --base` and `lint:daemon-tests`
  as prcheck runs them.
- Re-verify the remote cache endpoint responds `{"status":"enabled"}` with the
  Coolify token.
