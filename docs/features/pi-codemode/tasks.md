# Tasks: Pi Codemode

1. [x] Add the `pi_enable_codemode` setting to the config route contract and both route handlers.
2. [x] Add `codemodeConfig()` and the `codemode` field on `PiWorkerInit`; include it in the worker signature.
3. [x] Worker: embed the QuickJS WASM path, add the codemode extension outside plan and restricted runs, keep non-chat models, set runtime keys for the extra providers, allow the `codemode` tool.
4. [x] Compiled worker: bundle the codemode sandbox worker entry (`build.mjs`, `src/extensions/codemode/worker.ts`) and add the dependencies.
5. [x] UI: "Codemode, decision and image models" card with a switch on Settings > Agents > Tools.
6. [x] `piCodemodeConfig.test.ts` for the setting and the provider key filter.
7. [x] Keep a worker with a running turn when its signature changes, apply the change after the turn (`piWorkerReuse.test.ts`).
8. [x] Typecheck, lint, format, daemon and desktop suites.
9. [ ] After merge: confirm a packaged build's Pi worker can start a codemode script on each platform.
