// Scheduled tasks and triggers set up in Argos on the computer: list them, switch them on or
// off, and run a task now. Creating and editing stays on the desktop.
import type { ArgosClient } from "./argos";

export type TaskSchedule =
  | { kind: "once"; firesAt: number }
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekly"; dayOfWeek: number; hour: number; minute: number }
  | { kind: "cron"; expression: string; timezone?: string };

export type ScheduledTask = {
  id: string;
  name: string;
  enabled: boolean;
  trigger: TaskSchedule;
  action: { kind: "notify"; title: string } | { kind: "prompt"; title: string; message: string };
  lastFiredAt: number | null;
};

export type Trigger = {
  id: string;
  name: string;
  type: "webhook" | "folder" | "http" | "command" | "stream";
  config: {
    path?: string;
    pattern?: string;
    url?: string;
    every?: string;
    command?: string;
    follow?: boolean;
    kind?: "sse" | "websocket";
  };
  prompt: string;
  enabled: boolean;
  lastRunAt: number | null;
  lastEventAt?: number | null;
  lastError: string | null;
};

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "09:05", by hand: Hermes on Android has uneven `Intl` support. */
export function clock(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** When a task runs, in words. */
export function describeSchedule(schedule: TaskSchedule): string {
  switch (schedule.kind) {
    case "once": {
      const date = new Date(schedule.firesAt);
      return `Once, ${date.toLocaleDateString()} at ${clock(date.getHours(), date.getMinutes())}`;
    }
    case "daily":
      return `Every day at ${clock(schedule.hour, schedule.minute)}`;
    case "weekly":
      return `Every ${DAYS[schedule.dayOfWeek] ?? "week"} at ${clock(schedule.hour, schedule.minute)}`;
    case "cron":
      return `Cron: ${schedule.expression}`;
  }
}

/** What a task does when it runs. */
export function describeTaskAction(task: ScheduledTask): string {
  return task.action.kind === "prompt" ? `Prompt: ${task.action.message}` : `Notification: ${task.action.title}`;
}

/** What starts a trigger. */
export function describeTrigger(trigger: Trigger): string {
  if (trigger.type === "folder") {
    const where = trigger.config.path ?? "a folder";
    return trigger.config.pattern ? `Files matching ${trigger.config.pattern} in ${where}` : `Changes in ${where}`;
  }
  if (trigger.type === "http") {
    return `${trigger.config.url ?? "A URL"} · every ${trigger.config.every ?? "5m"}`;
  }
  if (trigger.type === "command") {
    return trigger.config.follow
      ? `Following ${trigger.config.command ?? "a command"}`
      : `${trigger.config.command ?? "A command"} · every ${trigger.config.every ?? "1m"}`;
  }
  if (trigger.type === "stream") {
    const kind = trigger.config.kind ?? (/^wss?:\/\//.test(trigger.config.url ?? "") ? "websocket" : "sse");
    return `${kind} ${trigger.config.url ?? "URL"}`;
  }
  return "A call to its webhook";
}

export async function listAutomations(
  client: ArgosClient,
): Promise<{ tasks: Array<ScheduledTask>; triggers: Array<Trigger> }> {
  const [{ settings }, { triggers }] = await Promise.all([
    client.route<{ settings: { tasks: Array<ScheduledTask> } }>("scheduledTasks.list", {}),
    client.route<{ triggers: Array<Trigger> }>("triggers.list", {}),
  ]);
  return { tasks: settings.tasks, triggers };
}

export async function setTaskEnabled(client: ArgosClient, id: string, enabled: boolean): Promise<void> {
  await client.route("scheduledTasks.toggle", { id, enabled });
}

export async function runTaskNow(client: ArgosClient, id: string): Promise<void> {
  await client.route("scheduledTasks.fireNow", { id });
}

export async function setTriggerEnabled(client: ArgosClient, id: string, enabled: boolean): Promise<void> {
  await client.route("triggers.toggle", { id, enabled });
}
