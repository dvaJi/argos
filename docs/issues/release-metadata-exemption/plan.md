# Plan

## Approach

Add `^apps/[^/]+/package\.json$` to the `RELEASE_PATTERNS` list in
`scripts/sdd-guard.mjs`. The release sync script only updates those manifests plus the
root `package.json`, which is already exempt.

## Affected interfaces

No runtime interfaces. The guard's classification of changed files changes only for
workspace package manifests.

## Data flow / compatibility

The guard reads the diff from its base commit and filters release metadata. App package
manifest version bumps now produce zero non-release changes, matching the documented
"release metadata is exempt" rule.

## Test strategy

- Run `bun run lint:sdd` on the release branch and confirm it passes.
- Run `bun run format` and `bun run check`.
