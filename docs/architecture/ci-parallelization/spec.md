# CI parallelization

## Problem

Release and packaging runs take 15-19 minutes and are bounded by the Windows arm64
job. Measured on 2026-12-14 (v0.14.0) and 2026-12-21 (scheduled build):

- Restoring the Bun package cache takes longer than downloading the packages. On
  Windows arm64 the restore took 405s and the install that followed 279s, because the
  cache and the workspace sit on different drives. A plain download onto the workspace
  drive takes 18s.
- The runtime cache is restored after `bun install`, whose postinstall has already
  downloaded the same runtimes. Its key also hashes `package.json`, so every version
  bump misses it.
- `classic-level` is compiled from source in every packaging job (20-90s).
- The platform builds wait for tag validation and a preflight that they do not use.
- The PR check runs independent steps one after another in a single job, and its
  remote-machine smoke spends 30s waiting for a request timeout: `WebSocketBridge`
  queues requests on a bridge that is permanently closed.

## Goal

Shorten PR checks and releases by removing that work and running independent work at
the same time, without dropping a check.

## Acceptance criteria

- Every check in `prcheck.yml` still runs, and any failure fails the workflow.
- The `release` job still needs tag validation, preflight and every platform build.
- No GitHub cache is written from a ref other than `master`.
- `WebSocketBridge.invoke` rejects immediately on a closed bridge.
- Packaged artifacts keep their names and targets.

## Constraints

- GitHub-hosted runners only; no paid larger runners.
- Caches must be optional: a miss makes a run slower, never wrong.

## Non-goals

- Reusable workflows shared by `build.yml` and `release.yml`, code signing, new
  platforms, running the desktop vitest suite in CI.

## Open questions

None.
