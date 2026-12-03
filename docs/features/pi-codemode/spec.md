# Pi Codemode

Last reviewed: 2026-12-03

## Background

Pi 1.7.0 ships `codemode` (`@earendil-works/pi-codemode`): instead of one tool
call per step, the model writes one sandboxed script (QuickJS WASM) that calls
tools in a single step. The same sandbox exposes a `models` API for decision
models (classify) and image models (generate images), which needs provider
credentials pi would otherwise not hold. Argos runs Pi in a separate worker
process per session (`apps/daemon/src/host/piWorker.ts`), spawned by
`PiProviderExecutionPort`, and packages that worker as a compiled executable.

## Goal

Let the user opt the Argos agent into codemode, with the decision and image
model APIs unlocked by the provider keys they already configured in Argos.

## Success Criteria

- A global setting `pi_enable_codemode` (boolean, default off), exposed in the
  settings route contract, read and written by the daemon and desktop config
  route handlers.
- Settings > Agents > Tools shows an "All agents" card with a switch. Its copy
  states the approvals and billing consequences and that it applies to new
  sessions.
- When on, a new Pi worker session gets pi's codemode tool, except in plan mode
  and read-only (restricted) runs.
- Worker credentials: for every enabled Argos provider whose id is one pi can
  use for decision and image models with an API key alone (`openrouter`,
  `openai`, `vercel-ai-gateway`, `github-copilot`, `typesafe`, `opencode`), the
  worker receives `{ id, apiKey }` (`apiKey`, else `oauthToken`). Providers
  with no key are not passed. Other providers (Anthropic, Cloudflare Workers
  AI, which also needs an account id, ...) are not passed.
- Decision and image models of the session's provider stay registered even
  when Argos overrides the provider's model catalog.
- The compiled `argos-pi-worker` can start the codemode sandbox (QuickJS WASM
  embedded; the sandbox worker entry is bundled).
- Daemon and desktop typecheck, lint, format and the test suites pass.

## Approvals

Every tool a script calls goes through the same permission gate as a direct
tool call: the extension runs with Argos' tool policy, so a script cannot
bypass an approval a plain call would have needed. This is a property of pi's
codemode extension (it calls the tools it is given) and is stated in the UI;
Argos adds no separate approval step for the script itself.

## Non-Goals

- No per-agent switch: the setting is global.
- No new credential entry: codemode only reuses keys already saved for Argos
  providers.
- No change for plan mode or read-only runs, which never get the tool.
- No support for providers that need more than an API key.

## References

- `createCodemodeExtension` and the `models` API in
  `@earendil-works/pi-codemode` 1.7.0.
- `codemodeConfig()` in `apps/daemon/src/host/pi-provider-execution.ts`.

## Open Questions

None.
