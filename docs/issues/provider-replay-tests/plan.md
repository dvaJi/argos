# Plan: provider replay tests

1. Fixtures in `apps/daemon/test/fixtures/replay/`: text, tool, failing, paused and
   permission turns, plus a README.
2. Harness in `providerReplay.test.ts`:
   - override `getWorker` with a fake worker whose stdin plays the next script on each
     `prompt`, and resumes a paused script on `abort`;
   - `idle()` waits until no script is playing;
   - the queue sender and settled handler are wired as in `index.ts`.
3. Scenarios listed in the spec.
4. Fixes: `PiProviderExecutionPort.publishPromptChange`, and the macrotask re-check in
   `waitForSession`.
