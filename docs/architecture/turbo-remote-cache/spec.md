# Turbo remote cache

## Problem

CI already uses a self-hosted Turborepo remote cache (TurboCache on Coolify, backed by
Cloudflare R2), wired through `TURBO_API`/`TURBO_TOKEN` secrets and verified live
(2026-12-13: CI logs show `Remote caching enabled`; R2 bucket `aipurrjects-turbo-cache`
received `argos/*` artifacts from that day's runs). But nothing in the repo documents
it, and `setup-build` still mirrors turbo results into a ~208 MB GitHub actions cache
(`.turbo`), duplicating what the remote cache already provides for every ref.

## Goal

Make the remote cache the single turbo cache; keep GitHub caches only for what the
remote cache cannot hold (bun packages, Electron/electron-builder downloads); document
the infra so it can be operated and used locally.

## Acceptance criteria

- `setup-build` no longer restores or saves `.turbo` via actions/cache.
- Durable facts are documented: `docs/guides/turbo-remote-cache.md` (infra map, local
  dev setup, verification, troubleshooting), CI guardrails bullet in
  `docs/release-flow.md`, link in `docs/README.md`.
- The completed `docs/architecture/release-ci-speedup/` folder is folded into
  `docs/release-flow.md` and deleted per SDD retention rules.
- The unused `vars.TURBO_API` GitHub variable (duplicate of the `TURBO_API` secret,
  referenced by no workflow) is deleted from the repo settings.
- `bun run format` and `bun run check` pass; YAML of every touched workflow parses.

## Constraints

- Do not change `turbo.json` (`remoteCache.enabled` stays), the workflows' env wiring,
  or the bun/Electron caches.
- Never commit token values; the doc points at Coolify as the source of truth.

## Non-goals

- Remote cache signing (`SIGNING_KEY`), R2 object lifecycle/pruning, moving
  `TURBO_API` from a secret to a variable, serving other repos (myliai2 already shares
  the server), argos-eval workflow copies.

## Open questions

None.
