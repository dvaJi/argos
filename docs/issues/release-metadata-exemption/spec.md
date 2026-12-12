# Release metadata exemption

## User need

`bun run release:sync-version` propagates the root release version to
`apps/desktop/package.json` and `apps/daemon/package.json`. These files are release
metadata, but the SDD guard only exempts the root `package.json`. Preparing `v0.13.0`
therefore fails `bun run check` and the release PR's SDD check with two
non-release changes.

## Goal

- Treat app package manifests updated by the release sync as release metadata.
- Keep the guard enforcing complete SDD folders for implementation changes.

## Acceptance criteria

1. `apps/<app>/package.json` changes are exempt from the SDD folder requirement.
2. Non-release implementation and configuration changes still require a complete SDD
   folder.
3. A release branch that only changes `package.json` files and `CHANGELOG.md` passes
   `bun run check`.

## Constraints

- Guard behavior only; no release script or package manifest changes.
- Keep the existing exemption list and folder completeness rules intact.

## Non-goals

- Exempting application source, tests or arbitrary workspace files.
- Changing how the guard resolves its base commit.

## Open questions

None.
