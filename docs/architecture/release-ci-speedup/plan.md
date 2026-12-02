# Plan

- `.github/actions/setup-build`: each cache is two steps, `actions/cache` when
  `github.ref == 'refs/heads/master'` and `actions/cache/restore` otherwise, same keys.
  New `electron-cache` input (default on). Non-packaging jobs (PR Check, preflight) turn
  it off, so a master preflight can't save the Electron key without installer tooling
  first (the packaging job would then hit it and never save).
- `build.yml` doubles as the cache warmer instead of a separate workflow with copied
  keys: `push` to master filtered on `bun.lock`, turbo configs, `electron-builder.yml`,
  setup-build and itself, plus a weekly `schedule` (GitHub evicts caches unused for
  7 days). Its runners and keys are the release's. Non-dispatch runs build all platforms
  and skip `upload-artifact`; only dispatch runs cancel in progress.
- Release prep commits change `package.json`/`CHANGELOG.md` only, not `bun.lock`, so the
  warmed keys stay valid for the tag.
- `ELECTRON_BUILDER_COMPRESSION_LEVEL=5` on the Linux build step of `release.yml` and
  `build.yml` only. It is read only by `archive.js` (tar.*/zip/NSIS); on Linux that is
  just the tar.gz. Not set for Windows/macOS, where it would change NSIS and the mac zip.

## Verification (post-merge; cache scoping can't be tested from a branch)

1. The master `build.yml` run saves `bun-install-*`, `turbo-v2-*`, `electron-v2-*` for
   Linux, Windows x64/arm64 and macOS. Bun and Electron caches are keyed per OS and
   arch (`runner.arch`), so Windows x64 and arm64 each get their own.
2. A new PR's setup-build logs a cache hit and no post-job save.
3. Next release: setup-build restores hit, no NSIS/dmgbuild/AppImage downloads, no post
   save; Linux tar.gz step ~1 min. Expected wall clock ~7–8 min (was ~15).
