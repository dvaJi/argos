# Tasks: stream deltas

- [x] 1. Measure snapshot sizes (see the spec).
- [x] 2. Shared diff and apply, the event and the route.
- [x] 3. Daemon tracker, publisher fan-out and resume route (`streamDeltas.test.ts`).
- [x] 4. Client SDK reassembler and bridge opt-in (`streamDeltaBridge.test.ts`).
- [x] 5. Mobile copy and connection wiring (`streamDeltas.test.ts`).
- [x] 7. Review fixes: bounded tracker memory; resume tested through the real dispatcher.
- [ ] 6. Manual check: stream a long turn with a large tool output on desktop and mobile,
      toggle the network mid-stream, and confirm the reply finishes without missing or
      repeated text.
