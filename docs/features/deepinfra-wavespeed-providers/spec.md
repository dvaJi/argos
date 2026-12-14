# DeepInfra and WaveSpeed providers

## Problem

Argos users cannot use two popular inference providers:

- **DeepInfra** (`https://docs.deepinfra.com/`, OpenAI-compatible API at
  `https://api.deepinfra.com/v1/openai`): its 80 chat models are already in the bundled
  provider DB, but the provider has no settings preset and no runtime registry entry, so
  `resolveAiSdkProviderDefinition` returns `null` for it and it cannot be used.
- **WaveSpeed AI** (`https://wavespeed.ai/docs/`): hosts an OpenAI-compatible LLM service
  at `https://llm.wavespeed.ai/v1` (Chat Completions, Responses, and Anthropic Messages;
  model IDs like `deepseek/deepseek-v4-flash`). No preset, and it is absent from the
  bundled provider DB (upstream `PublicProviderConf` does not list it).

## Goal

Make both providers first-class, selectable providers using the standard
openai-compatible runtime — no custom adapters.

## Acceptance criteria

- Settings shows disabled presets: DeepInfra (`https://api.deepinfra.com/v1/openai`) and
  WaveSpeed AI (`https://llm.wavespeed.ai/v1`), each with official/apiKey/docs/models
  links (docs.deepinfra.com; wavespeed.ai/docs) and `defaultBaseUrl`.
- `resolveAiSdkProviderDefinition` resolves both ids:
  - `deepinfra`: models from the bundled provider DB (`providerDbSourceId: "deepinfra"`,
    group `default`), checked via a real generation against
    `deepseek-ai/DeepSeek-V4-Flash` (present in the bundled catalog).
  - `wavespeed`: models fetched live from `https://llm.wavespeed.ai/v1/models`
    (verified: endpoint exists, 401 without a key), checked via a real generation against
    `deepseek/deepseek-v4-flash` (WaveSpeed's documented reference model).
- Preset tests added in `defaultProviders.test.ts` following the existing pattern; the
  unique-id, `defaultBaseUrl`, and China-filter invariants keep passing.

## Constraints

- Standard openai-compatible runtime only; both providers verified against their own
  docs (DeepInfra OpenAI-compatible endpoints; WaveSpeedAI LLM service overview).
- Bundled `providers.json` is NOT modified: deepinfra is already in it (upstream);
  wavespeed model listing comes live from the provider — the no-workaround way, since
  upstream does not carry WaveSpeed and hand-editing the generated catalog would be
  overwritten by the next `fetch:provider-db` run.

## Non-goals

- WaveSpeed media generation (task-based image/video/audio API) — separate feature if
  wanted.
- Catalog overrides for WaveSpeed pricing/limits metadata.
- Anthropic-Messages routing for WaveSpeed (`anthropicBaseUrl`) — the OpenAI Chat
  Completions protocol covers Argos usage.

## Open questions

None (WaveSpeed scope confirmed against its LLM service docs; live model listing chosen
over catalog overrides).
