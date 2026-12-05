/**
 * Scheduled tasks stop hook for beforeQuit phase
 * Cancels all armed timers so the scheduler does not fire during shutdown.
 */

import type { LifecycleHook, LifecycleContext } from "@argos/shared/presenter";
import { presenter } from "#/presenter";
import { LifecyclePhase } from "@argos/shared/lifecycle";

export const scheduledTasksStopHook: LifecycleHook = {
  name: "scheduled-tasks-stop",
  phase: LifecyclePhase.BEFORE_QUIT,
  priority: 30,
  critical: false,
  execute: async (_context: LifecycleContext) => {
    if (!presenter) {
      return;
    }
    presenter.scheduledTasks.stop();
  },
};
