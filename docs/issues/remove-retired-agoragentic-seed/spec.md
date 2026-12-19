# Remove retired Agoragentic from the bundled ACP registry seed

## User need

Fresh Argos setups initialize the ACP registry from
`apps/desktop/resources/acp-registry/registry.json`. That bundled snapshot still contains
`agoragentic-acp` (`agoragentic-mcp@1.3.0`), which upstream removed from the ACP registry
(agentclientprotocol/registry#875) and whose npm relay Agoragentic advises against
installing. `AcpRegistryService` loads the seed as built-in and `AcpLaunchSpecService`
turns its `npx` distribution into a launch spec, so fresh setups offer a retired agent.
No change to manually configured agents is requested.

## Goal

Refresh the bundled desktop ACP registry snapshot from upstream so the built-in list no
longer offers `agoragentic-acp` or ships its icon, and guard against the retired entry
returning.

## Acceptance criteria

1. `apps/desktop/resources/acp-registry/registry.json` matches a fresh fetch of the
   upstream ACP registry and contains no `agoragentic-acp` entry.
2. `apps/desktop/resources/acp-registry/icons/agoragentic-acp.svg` is removed, while every
   remaining CDN icon referenced by the snapshot is still present.
3. `bundledAcpRegistry.test.ts` asserts that neither the `agoragentic-acp` manifest entry
   nor its icon returns.
4. Manually configured/local agents and the registry/lancher services' code paths are
   unchanged.
5. `bun run format` and `bun run check` pass, and the bundled ACP registry test passes.

## Constraints

- Refresh via the existing `bun run fetch:acp-registry` script rather than hand-editing
  individual entries.
- Do not change `AcpRegistryService`, `AcpLaunchSpecService`, or user-data handling.

## Non-goals

- Migrating or deleting existing user-configured Agoragentic launch specs.
- Pinning or filtering retired agents in the runtime service.
