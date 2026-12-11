# Replay fixtures

Synthetic Pi worker event scripts (one `PiWorkerEvent` per line), replayed through the real
`PiProviderExecutionPort`, `TurnCoordinator` and `BunSessionRepository` by
`test/providerReplay.test.ts`. They are written by hand from the worker protocol
(`src/host/piWorkerProtocol.ts`), not recorded from a live model.

A `{"type":"__pause"}` line stops the script until the test releases it. The test uses
this to act mid-turn, for example to queue a message, stop the turn, or answer a prompt.
