# Tasks: restart recovery

- [x] 1. Shutdown gate on `TurnCoordinator` (`apps/daemon/test/restartRecovery.test.ts`).
- [x] 2. Gate set first in shutdown and `close()`.
- [x] 3. Recover `blocked`; recovered prompts no longer need action.
- [x] 4. Boot order: reconcile, recover, then drain all but interrupted sessions (`restartRecovery.test.ts`).
- [x] 5. Claim-deliver-delete with delivery tags; reconciliation (`crashWindows.test.ts`).
- [x] 6. Crash-safe command receipts with recovery from tags (`crashWindows.test.ts`).
- [x] 7. Queued payloads keep provenance and tags (`crashWindows.test.ts`).
- [x] 8. Desktop stops the daemon over stdin; the daemon stops when the pipe closes
      (`parentControl.test.ts`, desktop `sidecarManager.test.ts`).
- [x] 9. Orphan sweep after a crash, including a real kill of a leftover process (`orphanSweep.test.ts`).
- [x] 10. Mobile shows recovered prompts as expired (`chatModel.test.ts`).
- [x] 13. Review fix (PR #165): the boot drain waits for MCP and plugin servers (capped at 60s),
      so saved inputs run with their tools.
- [ ] 11. Manual check: queue a message during a long turn, `systemctl restart argos-daemon`,
      and confirm the message is still queued; queue on an idle session before a restart and
      confirm it runs after boot.
- [ ] 12. Manual check: quit the desktop app on Windows during a turn and confirm the daemon
      logs a graceful shutdown and no agent processes remain.
