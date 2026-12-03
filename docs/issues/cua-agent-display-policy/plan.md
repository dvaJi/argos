# Plan: CUA agent_display policy fix

## Approach

Data-only policy fix plus a logic regression test; no runtime code changes.

1. **Policy** — add `agent_display: "ask"` to `plugins/cua/plugin.json` and
   keep the `policies/tool-policy.json` mirror in sync (tests assert
   equality; packaging rewrites the mirror in catalog order).
2. **Packaging carve-out** — declare `agent_display` as darwin-only in
   `CUA_PLATFORM_SPECIFIC_TOOL_PLATFORMS` (`scripts/package-plugin.mjs`) so
   non-darwin targets accept the policy entry their catalogs lack.
3. **Regression test** — new `packagePluginCuaPolicy.test.ts` (desktop main
   suite) imports the real `scopeCuaToolPolicyToTarget` (now exported) and
   exercises darwin + win32 fixtures built from the checked-in policy,
   including a reproduction of the exact master error without the policy
   entry. Extend `pluginPresenter.test.ts` to pin the `ask` decision and the
   carve-out line.

## Alternatives considered

- Pin/downgrade the driver — rejected: 0.72.0 is the release #135 staged and
  verified; hiding the new tool would silently drop the capability.
- `allow` for `agent_display` — rejected: creating a display changes the
  user's system state; the policy reserves `allow` for read-only tools.
- Silent default for uncovered catalog tools in the packaging script —
  rejected: the hard failure is what surfaced upstream drift; defaulting
  would auto-allow future unknown tools.

## Risks

- Upstream may ship `agent_display` in non-darwin catalogs later; then the
  `invalidPlatformTools` check would fail those platforms until the map is
  updated. That is the intended loud signal, not a silent mismatch.
