# Plan: restart recovery follow-ups

1. `piWorkerPool.ts`: `selectWorkersToEvict` (idle limit first, then least recently used
   over the cap; skips busy workers and the requested one).
2. `PiProviderExecutionPort`:
   - `lastUsedAt` on each worker (request and settle);
   - `evictIdleWorkers` after each spawn and on a 1-minute unref'd timer, cleared in
     `dispose`;
   - `workerBusy` checks the turn, the coordinator reservation, MCP calls in flight and
     pending prompts.
3. `bootRecovery.autoContinueAtBoot` and `BunSessionRepository.lastUserCommandId`. Wired
   in `index.ts` after MCP startup when the setting is on.
4. Tests: `piWorkerPool.test.ts`, and the auto-continue cases in `restartRecovery.test.ts`.
