# Plan: stream deltas

1. `packages/shared-contracts/src/streamDeltas.ts`: the op schema, `diffStreamBlocks`
   (per-block JSON compare, then append detection one level deep) and `applyStreamDelta`.
   The `chat.stream.delta` event and the `chat.stream.resume` route are registered.
2. Daemon:
   - `streamDeltaTracker.ts`: seq, diff base, the last 128 deltas, resume, and a TTL after
     the stream ends;
   - `BunEventPublisher`: splits `chat.stream.updated` into delta and snapshot fan-out, and
     builds each envelope once and only when needed. It ends tracking on completed or
     failed, and exposes `resumeStream`;
   - the dispatcher answers `chat.stream.resume`, and the welcome advertises `streamDeltas`.
3. Client SDK: `StreamDeltaReassembler`. The bridge sends the opt-in as a separate,
   additive subscribe, rebuilds snapshots, and clears on reconnect.
4. Mobile: `streamDeltas.ts` (a copy of the apply and reassembler code) wired into
   `ArgosConnection`.
5. Tests: daemon `streamDeltas.test.ts`, desktop `streamDeltaBridge.test.ts`, mobile
   `streamDeltas.test.ts`.
