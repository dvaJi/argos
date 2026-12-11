# Tasks: command receipts

- [x] 1. `CommandReceiptStore` with in-flight sharing, stored results, conflict check, prune
      (`apps/daemon/test/commandReceipts.test.ts`).
- [x] 2. `daemon_command_receipts` table and index in `db-init.ts`.
- [x] 3. `CommandIdSchema` and optional `commandId` on `chat.sendMessage` and
      `sessions.queuePendingInput`.
- [x] 4. Dispatcher `withCommandReceipt` on both routes
      (`apps/daemon/test/daemonCommandReceiptRoutes.test.ts`).
- [x] 5. Daemon wiring: store, prune at start, `features: ["commandReceipts"]` in the welcome.
- [x] 6. Mobile: welcome `features`, `routeCommand` with same-id retry gated on the feature,
      used by send and queue (`apps/mobile/src/lib/commands.test.ts`).
- [ ] 7. Manual check against a daemon: drop the network mid-send on mobile and confirm one
      turn starts.
