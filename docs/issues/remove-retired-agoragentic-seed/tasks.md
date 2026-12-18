# Tasks

- [x] Run `bun run fetch:acp-registry` to refresh the desktop seed and drop the retired
  `agoragentic-acp` entry and icon.
- [x] Add a regression test for the retired manifest entry and icon absence in
  `apps/desktop/test/main/presenter/configPresenter/bundledAcpRegistry.test.ts`.
- [x] Confirm no changes to `AcpRegistryService`, `AcpLaunchSpecService`, or manually
  configured agents.
- [x] Validate: targeted bundled-registry vitest (6/6), registry service suite (9/9),
  `bun run format`, `bun run check`.
