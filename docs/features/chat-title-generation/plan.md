# Plan

## Approach

- `apps/daemon/src/host/sessionTitle.ts`: provisional title, prompt and output cleanup.
- `apps/daemon/src/host/sessionTitleService.ts`: decides whether a chat needs a title, picks the
  model, calls it, and saves the result.
- `createTurnRouter` reports started turns (`onTurnStarted`). Every send goes through it, so this
  is the only trigger. It is not awaited: the router holds the session lock.
- `BunSessionRepository.renameIfTitle` updates the title only while it still has the expected
  value. That compare-and-set is what protects a title chosen meanwhile.
- The ACP port forwards `session_info_update` titles. While a generation is running, the agent's
  title is kept as its fallback.

## Affected interfaces

- `ProviderExecutionPort.generateCompletion` accepts an optional `abortSignal`.
- `generateCompletion` passes system messages as the AI SDK's `instructions`. The SDK rejects them
  inside `messages`, so every call with one failed (`sessions.translateText` too).
- `sessions.summaryTitles` uses the same prompt.

## Data flow / compatibility

Saving a title publishes the existing `sessions.updated` event. Desktop already refreshes from
it. The mobile chat list does too; its open chat now rereads the header on that event.

## Test strategy

`apps/daemon/test/sessionTitle.test.ts` covers the service on a real in-memory repository, the
output cleanup and the router hook. `llmUtilityExecution.test.ts` runs a completion against a local
HTTP server. Then format, check, knip, and the daemon and mobile tests.
