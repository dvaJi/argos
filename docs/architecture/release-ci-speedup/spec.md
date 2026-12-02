# Release CI speed-up

## Problem

The v0.9.0 release run (`46790948744`) took ~15 min wall clock. Measured causes:

- **Cold caches on every release.** setup-build saved bun/turbo/Electron caches from
  whatever ref ran it. GitHub scopes a cache to the saving ref, and a run can read only
  its own ref and the default branch. Master never saved anything, so each tag started
  cold: Windows arm64 spent 367 s in `bun install` and 101 s downloading NSIS. Every job
  then spent 39–58 s saving caches to the tag ref, which nothing reads again.
- **PRs duplicate caches.** Each PR saved its own ~416 MB bun + ~208 MB turbo cache
  (repo at 7.1 GB of the 10 GB quota). A new PR has nothing to restore; one PR Check
  spent 18 min in a cold `bun install` hitting registry retries.
- **Linux tar.gz.** electron-builder gzips with 7-Zip at `-mx=9`: the AppImage took 38 s,
  the tar.gz ~7.5 min. Local benchmark on 356 MB: `-mx=9` 139 s / 145 MB,
  `-mx=5` 23 s / 147 MB.

## Acceptance criteria

- Caches are written only from `master`; PR, tag and other runs restore them read-only.
- `build.yml` runs on master when a cache key input changes, plus weekly, packaging every
  release platform so the Electron/electron-builder tooling caches are filled. Those runs
  upload no artifacts.
- The Linux release still ships the AppImage and tar.gz; the tar.gz uses level 5.
- No change to what ships, except the tar.gz being ~1% larger.

## Non-goals

- Dropping the Linux tar.gz, upload compression tuning, turbo `--affected` base ref,
  skipping the `classic-level` rebuild (win32-arm64 has no prebuild), payload size work.
