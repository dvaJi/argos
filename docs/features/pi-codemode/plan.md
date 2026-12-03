# Plan: Pi Codemode

## Approach

Carry one opt-in flag and the keys codemode needs from the settings store to
the Pi worker's session creation, through the existing worker init message.

1. **Setting** (`packages/shared-contracts/src/routes/config.routes.ts`): add
   `pi_enable_codemode` to the setting keys, the settings snapshot schema and
   the `SettingsChange` union. Both config route handlers
   (`apps/daemon/src/dispatch/config/configRouteSupport.ts`,
   `apps/desktop/src/main/routes/config/configRouteSupport.ts`) read it with a
   `false` default; writes go through the existing `setSetting` path.
2. **Credentials** (`apps/daemon/src/host/pi-provider-execution.ts`):
   `codemodeConfig(configPresenter)` returns `undefined` unless the setting is
   exactly `true`; otherwise `{ providers }` built from the enabled providers
   in `CODEMODE_MODEL_PROVIDER_IDS` that have a key. It is part of
   `PiWorkerInit` and of the worker signature in `getWorker()`.
3. **Worker protocol** (`apps/daemon/src/host/piWorkerProtocol.ts`):
   `PiWorkerInit.codemode?: { providers: Array<{ id: string; apiKey: string }> }`.
4. **Worker** (`apps/daemon/src/host/piWorker.ts`): embed the QuickJS WASM
   path for pi's config module; when `codemode` is set and the run is neither
   plan mode nor restricted, add `createCodemodeExtension({ mode: "on" })`,
   keep the provider's non-chat models registered, set runtime API keys for the
   extra providers, and allow the `codemode` tool (`allowedTools` plus
   `codemode`, or `defaultTools: ["+codemode"]` when no allowlist is set).
5. **Compiled worker** (`apps/daemon/build.mjs`): bundle
   `src/extensions/codemode/worker.ts` (which re-exports
   `@earendil-works/pi-codemode/worker`) as an extra entrypoint, because pi
   resolves its sandbox worker by that path inside the executable.
6. **UI** (`packages/ui/settings/components/ArgosAgentsSettings.tsx`): a
   `useGlobalToggleSetting` hook shared with the PowerShell tool switch, and a
   card with a switch on the Tools tab.

## Data Flow

```text
Settings > Agents > Tools (switch)
  -> configClient.setSetting("pi_enable_codemode", value) -> settings store
  -> PiProviderExecutionPort.buildInit() -> codemodeConfig(configPresenter)
  -> PiWorkerInit.codemode (part of the worker signature)
  -> piWorker.ts: createCodemodeExtension + runtime keys + non-chat models
  -> pi session tools: codemode
```

## When the setting takes effect

The codemode config is part of the worker signature, so a new worker is built
for the session the next time one is requested after the change. A worker with
a turn in progress is kept until that turn settles: a steer or follow-up must
reach the turn that is running, and replacing the worker mid-turn would fail
it. In practice the tool appears on the next turn started after the switch
(the UI says "applies to new sessions").

## Affected Files

- `packages/shared-contracts/src/routes/config.routes.ts`
- `apps/daemon/src/dispatch/config/configRouteSupport.ts`
- `apps/desktop/src/main/routes/config/configRouteSupport.ts`
- `apps/daemon/src/host/pi-provider-execution.ts`
- `apps/daemon/src/host/piWorkerProtocol.ts`
- `apps/daemon/src/host/piWorker.ts`
- `apps/daemon/src/extensions/codemode/worker.ts`
- `apps/daemon/src/types/wasm.d.ts`
- `apps/daemon/build.mjs`, `apps/daemon/package.json`, `package.json`
- `packages/ui/settings/components/ArgosAgentsSettings.tsx`

## Compatibility

- Off by default; with the setting unset the init message, the worker's tools
  and the compiled worker behave as before.
- The setting is additive to the config route contract; older clients that do
  not know it are unaffected.

## Test Strategy

- `apps/daemon/test/piCodemodeConfig.test.ts`: the setting must be exactly
  `true`; keys are passed only for enabled providers pi can use.
- `apps/daemon/test/piWorkerReuse.test.ts`: a running turn keeps its worker
  when the signature changes (the stand-in worker process logs what it gets).
- `bun run typecheck`, `bun run lint`, `bun run format`, daemon and desktop
  suites; a packaged build to confirm the compiled worker starts.
