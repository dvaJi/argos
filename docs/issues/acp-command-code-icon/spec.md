# Command Code ACP icon missing

## Problem

The Command Code agent renders with the generic letter-fallback tile instead of its
logomark in Argos UIs (agent picker, floating button, settings).

## Root cause

- Command Code is a curated ACP agent whose icon URL
  (`https://cdn.agentclientprotocol.com/registry/v1/latest/command-code.svg`) is **not
  hosted upstream** (404) — the official registry does not include the agent yet. That is
  why the official logomark is bundled at
  `apps/desktop/resources/acp-registry/icons/command-code.svg`
  (added in `c45fa85a` / `9c8d1ea8`).
- Icon markup is served by the **daemon** since `3067711a` ("daemon-owned state…", #67):
  the desktop forwards `getAcpRegistryIconMarkup` via a daemon route. Every other agent's
  icon still resolves because their CDN URLs are live and get downloaded into the
  daemon's icon cache.
- The daemon-side `AcpRegistryService` is constructed **without `appPath`**
  (`DaemonAcpConfigDeps` never had one), so its only built-in root is
  `<cwd>/resources/acp-registry`, which never contains the icons (they live under
  `apps/desktop/resources/`). The daemon build (`apps/daemon/build.mjs`) also bundles the
  model DB but not `acp-registry`.
- Net effect: cache miss + no built-in candidate → `getIconMarkup` returns `null` → UI
  falls back to the letter tile. Command Code is the only agent whose only icon source is
  the bundled file, so it is the only visibly broken one.

## Goal

Restore the Command Code icon everywhere and make the daemon resolve bundled ACP
registry resources in dev and packaged builds, with regression guards so this cannot
silently break again.

## Acceptance criteria

- `DaemonAcpConfig` accepts and forwards an `appPath` to `AcpRegistryService`; the daemon
  host resolves the resource root (packaged: next to the executable; dev:
  `apps/desktop`).
- `apps/daemon/build.mjs` bundles `resources/acp-registry/` (registry.json + icons) next
  to the daemon binary, failing the build when the source is missing (like the DuckDB
  bindings) instead of silently warning.
- Daemon tests: (1) the bundled `command-code.svg` exists and an
  `AcpRegistryService` rooted at `apps/desktop` returns SVG markup for it; (2) the
  `DaemonAcpConfig` → service wiring forwards `appPath` (fixture-based). The first also
  guards the icon file against future deletion.
- `bun test` (daemon), `bun run check`, `bun run format` pass.

## Constraints

- No schema/UI changes; the resolution path (cache → built-in roots) is unchanged.
- Keep the service contract (`appPath` containing `resources/`) aligned with the
  desktop's packaged layout.

## Non-goals

- Upstream registry submission for Command Code (tracked in the original feature).
- Rebranding/re-fetching the icon asset.

## Open questions

None.
