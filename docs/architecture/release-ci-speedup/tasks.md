# Tasks

- [x] Measure the v0.9.0 release and recent PR Check runs; benchmark 7-Zip gzip levels
- [x] setup-build: save only from master; `electron-cache` input
- [x] PR Check and preflight jobs: `electron-cache: "false"`
- [x] build.yml: master push (path-filtered) + weekly warm-up, no uploads for warm-ups
- [x] Linux build: `ELECTRON_BUILDER_COMPRESSION_LEVEL=5` in release.yml and build.yml
- [x] setup-build: key the Bun install cache by `runner.arch` too (Windows builds x64 and arm64, which install different native packages; one shared key let only the first job save)
- [x] Format, lint, YAML parse
- [ ] After merge: verify the first master build.yml run saves caches
- [ ] Next release: compare job times; then fold into docs/release-flow.md and delete this folder
