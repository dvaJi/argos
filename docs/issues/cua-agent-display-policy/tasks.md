# Tasks: CUA agent_display policy fix

- [x] 1. Diagnose master `build-mac (arm64)` failure: `plugin:bundle` →
      `CUA tool policy/catalog mismatch (missing: agent_display; extra: none)`.
- [x] 2. Confirm upstream shape: `agent_display` is darwin-only in
      cua-driver-rs v0.72.0 (`platform-macos/src/tools/agent_display.rs`),
      virtual-display management tool, `read_only: false`.
- [x] 3. Add `agent_display: "ask"` to `plugins/cua/plugin.json` and sync
      `plugins/cua/policies/tool-policy.json`.
- [x] 4. Add `agent_display: Object.freeze(['darwin'])` to
      `CUA_PLATFORM_SPECIFIC_TOOL_PLATFORMS` in `scripts/package-plugin.mjs`
      and export `scopeCuaToolPolicyToTarget`.
- [x] 5. Add `apps/desktop/test/main/scripts/packagePluginCuaPolicy.test.ts`
      (darwin pass, win32 tolerance, mismatch reproduction) and extend
      `pluginPresenter.test.ts` (decision + carve-out pins).
- [x] 6. Mutation check: with the policy entry removed the new test fails
      with the exact master error (and the carve-out removal fails the win32
      case).
- [x] 7. `bun run format`, `format:check`, `lint`, `knip`, `typecheck` (17/17),
      desktop 219 files + daemon 626 tests green.
- [ ] 8. Commit to master; master "Build Application" green on the fix commit.
