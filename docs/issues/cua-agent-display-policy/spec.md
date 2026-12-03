# Issue: master build-mac (arm64) fails on CUA tool policy/catalog mismatch

## Symptom

Master's "Build Application" workflow has failed on every merge commit since
#135 (CUA), always in the `build-mac (arm64)` job at the `plugin:bundle`
step, while the PR `build-check` on each PR head was green:

```
CUA tool policy/catalog mismatch (missing: agent_display; extra: none)
error: script "plugin:bundle" exited with code 1
```

Windows (x64/arm64) and Linux (x64) packaging succeed, so the failure is
darwin-specific.

## Root cause

`scripts/package-plugin.mjs` (`scopeCuaToolPolicyToTarget`) validates the
staged driver's per-target `tool-catalog.json` against the plugin manifest's
`toolPolicies`: every catalog tool must have a policy entry. Upstream
`cua-driver-rs v0.72.0` added a darwin-only `agent_display` tool
(`crates/platform-macos/src/tools/agent_display.rs`: create/list/remove a
virtual display the agent works on). The catalog for darwin targets therefore
ships `agent_display`, but `plugins/cua/plugin.json` did not cover it, and
only the darwin catalog contains the tool.

The PR check never caught it because `build-check` does not run multi-platform
plugin packaging; only master's "Build Application" does. The #135 and #136
merge runs of that workflow were cancelled by concurrency (the runs for
`8ded5363` never completed), so the first completed signal after #135 was the
#136 merge commit — red.

## Fix

- Add `"agent_display": "ask"` to `plugins/cua/plugin.json` (source of truth)
  and the `plugins/cua/policies/tool-policy.json` mirror. `"ask"` matches the
  policy's grading: informational tools are `allow`, anything that changes the
  user's system (`launch_app`, `set_window_frame`, …) is `ask`. Creating or
  removing a virtual display reconfigures the user's machine, and
  `agent_display` is the documented companion of `set_window_frame`.
- Add `agent_display: Object.freeze(['darwin'])` to
  `CUA_PLATFORM_SPECIFIC_TOOL_PLATFORMS` in `scripts/package-plugin.mjs`, so
  win32/linux packaging tolerates the policy entry missing from their catalogs
  (the mirror image of the darwin failure).

## Verification

- New `apps/desktop/test/main/scripts/packagePluginCuaPolicy.test.ts` runs the
  real `scopeCuaToolPolicyToTarget` against fixture catalogs derived from the
  checked-in policy: darwin (with `agent_display`) passes, win32 tolerates the
  darwin-only policy entry, and a policy without `agent_display` reproduces
  the exact master error.
- `pluginPresenter.test.ts` pins the `ask` decision and the platform-map
  entry.
- Full desktop suite, lint, format, knip, typecheck green; master
  "Build Application" green after the fix commit.
