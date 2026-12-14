# Pi package updates with changelog

## Problem

Argos agents use Pi packages (npm packages tagged `pi-package`, e.g. the default
`@ff-labs/pi-fff`) recorded per-agent in the Pi profile. The settings panel can list,
search, install and remove them, but there is no way to know an installed package has a
newer npm release, to update it, or to review what changed (changelog) before updating.

## Goal

Add update checking, one-click update, and changelog viewing for installed Pi packages,
through the existing typed-route stack (contract → daemon handler → typed client →
settings panel).

## Acceptance criteria

- `piPackages.checkUpdates` resolves every installed npm-source package against the npm
  registry (`dist-tags.latest`), reporting pinned spec, latest version, and whether an
  update is available; non-registry sources (git URLs, local paths) are reported as
  unsupported instead of failing the whole check.
- `piPackages.update` bumps one installed entry to the latest version, preserving
  object-form payloads (`extensions`/`skills`/`prompts`/`themes`); explicitly updating an
  unpinned source re-pins it to the resolved latest version.
- `piPackages.changelog` returns changelog markdown for an npm package: GitHub releases
  when the package has a GitHub repository (assembled from release notes), falling back
  to the repo's `CHANGELOG.md` (raw HEAD), then to the versioned file on unpkg; truncated
  with a flag when over the size cap; clear error when nothing is found.
- Settings → Pi packages panel: "Check updates" action, per-package update badge
  (`vA → vB`) with an Update button, and a Changelog dialog per installed package.
- Route contracts registered in `ARGOS_ROUTE_CATALOG`; typed client methods added;
  daemon manager unit tests cover spec parsing, update detection, update application
  (payload preserved), and changelog assembly/fallbacks with a mocked fetch.

## Constraints

- No new dependencies: npm registry/docs fetched with `fetch`; version comparison via a
  small local semver-style comparator (prerelease sorts before release).
- Respect npm API etiquette: encoded scoped names, 10s timeouts, no retries on submit.
- Daemon file I/O in the manager keeps its documented sync exception; new methods are
  network-only.

## Non-goals

- Auto-updating packages in the background or on session start.
- Updating the Pi runtime itself (`@earendil-works/pi-coding-agent` pinned at build
  time) — that is a release-engineering concern.
- Git-source package updating.

## Open questions

None.
