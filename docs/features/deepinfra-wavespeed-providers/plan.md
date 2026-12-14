# Plan

## Implementation approach

1. `packages/backend-core/src/config/providers.ts` — append two `DEFAULT_PROVIDERS`
   presets (`LLM_PROVIDER_BASE` shape: id, name, apiType `openai-completions`, empty
   apiKey, baseUrl, `enable: false`, `websites` with official/apiKey/docs/models/
   defaultBaseUrl):
   - `deepinfra` — baseUrl `https://api.deepinfra.com/v1/openai`; docs
     `https://docs.deepinfra.com/`; apiKey `https://cloud.deepinfra.com/dash/keys`;
     models `https://deepinfra.com/models`.
   - `wavespeed` — baseUrl `https://llm.wavespeed.ai/v1`; docs
     `https://wavespeed.ai/docs/llm-service-overview`; apiKey
     `https://wavespeed.ai/accesskey`; models `https://wavespeed.ai/llm`.
2. `packages/backend-core/src/provider/registry.ts` — two `PROVIDER_ID_REGISTRY`
   entries:
   - `deepinfra`: `OPENAI_BASE` + `modelSource: "provider-db"`,
     `providerDbSourceId: "deepinfra"`, `providerDbGroup: "default"`,
     `checkStrategy: "generate-text"`, `credentialStrategy: "api-key"`,
     `checkModelId: "deepseek-ai/DeepSeek-V4-Flash"`, prompt `Hello`, temp `0.2`,
     maxTokens `16`.
   - `wavespeed`: `OPENAI_BASE` + `checkStrategy: "generate-text"`,
     `credentialStrategy: "api-key"`, `checkModelId: "deepseek/deepseek-v4-flash"`,
     prompt `Hello`, temp `0.2`, maxTokens `16` (modelSource stays `openai` → live
     `GET {baseUrl}/models`).
3. `apps/desktop/test/main/presenter/configPresenter/defaultProviders.test.ts` — add
   preset assertions and registry-resolution assertions in the existing style.

## Affected interfaces

- `DEFAULT_PROVIDERS` gains two entries (settings provider list; daemon mirror reads the
  same export).
- Provider registry resolution for ids `deepinfra` / `wavespeed`.

## Data flow

Unchanged — both ride the openai-compatible runtime: settings preset → provider config
(apiKey + baseUrl) → `resolveAiSdkProviderDefinition` → `createOpenAICompatible` chat
models; DeepInfra model metadata from the bundled DB, WaveSpeed model list fetched live
from `/v1/models` with the user's key.

## Compatibility

- Additive only; no existing provider behavior changes. The provider-DB mapping for
  deepinfra reuses the existing loader path used by mistral/upstage/kimi-for-coding.

## Test strategy

- Extend `defaultProviders.test.ts` (presets + registry resolution + invariants).
- `bun run check` (lint suite + turbo typecheck + `typecheck:scripts` on master this is
  plain typecheck), `bun run format`.
- Desktop vitest suite covering providers (`bun run test:main` subset or full).
