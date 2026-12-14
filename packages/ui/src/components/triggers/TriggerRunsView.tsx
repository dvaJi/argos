import { useState } from "react";
import type { ReactNode } from "react";
import { Icon } from "@iconify/react";
import type { TriggerRun, TriggerRunCounts, TriggerRunStatus, TriggerType } from "@argos/shared/triggers";
import { Button } from "#shadcn/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#shadcn/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "#shadcn/components/ui/select";
import { Switch } from "#shadcn/components/ui/switch";
import { formatAge } from "#/components/threads/threadSidebarLogic";
import { TRIGGER_TYPE_ICONS } from "./triggerTypeIcons";

const ALL = "all";

const STATUS: Record<TriggerRunStatus, { label: string; icon: string; className: string }> = {
  queued: { label: "In queue", icon: "lucide:clock", className: "text-muted-foreground" },
  starting: { label: "Starting", icon: "lucide:loader-circle", className: "text-primary motion-safe:animate-spin" },
  running: { label: "Running", icon: "lucide:loader-circle", className: "text-primary motion-safe:animate-spin" },
  waiting: {
    label: "Needs your answer",
    icon: "lucide:message-circle-question",
    className: "text-amber-600 dark:text-amber-400",
  },
  done: { label: "Done", icon: "lucide:circle-check", className: "text-emerald-600 dark:text-emerald-400" },
  failed: { label: "Failed", icon: "lucide:circle-x", className: "text-destructive" },
  cancelled: { label: "Stopped", icon: "lucide:circle-slash", className: "text-muted-foreground" },
};

export interface TriggerRunsViewProps {
  /** Null while loading. Active runs first, then waiting ones in order, then finished ones. */
  runs: Array<TriggerRun> | null;
  counts: TriggerRunCounts;
  triggers: Array<{ id: string; name: string; type: TriggerType; enabled: boolean }>;
  triggerId: string | null;
  failedOnly: boolean;
  now: number;
  error: string | null;
  onSelectTrigger(triggerId: string | null): void;
  onFailedOnly(value: boolean): void;
  onOpen(run: TriggerRun): void;
  onCancel(run: TriggerRun): void;
  onClearQueue(): void;
  onManage(): void;
}

/**
 * What triggers are doing (docs/features/trigger-runs): active runs, the queue, and recent results.
 *
 *   Triggers                  [All triggers v] [Manage]
 *   2 running · 1 needs you · 14 in queue · 1 failed today
 *   Now      ◌ #12 Crash on start        GitHub fixes · Running 4m   [Stop]
 *   Queue    ◷ #14 Broken link           GitHub fixes · In queue 2m  [Remove]
 *   Recent   ✓ #11 Typo in readme        GitHub fixes · Done 1h ago, took 6m
 */
export default function TriggerRunsView(props: TriggerRunsViewProps) {
  const { runs, counts, triggers, triggerId, failedOnly, now, error } = props;
  const [confirmClear, setConfirmClear] = useState(false);
  const finished = (runs ?? []).filter((run) => run.finishedAt !== null);
  const queued = (runs ?? []).filter((run) => run.status === "queued");
  const active = (runs ?? []).filter((run) => run.finishedAt === null && run.status !== "queued");
  const off = new Set(triggers.filter((trigger) => !trigger.enabled).map((trigger) => trigger.id));
  const selected = triggers.find((trigger) => trigger.id === triggerId);
  const renderRuns = (list: Array<TriggerRun>) => (
    <ul className="flex flex-col gap-px">
      {list.map((run) => (
        <RunRow
          key={run.id}
          run={run}
          now={now}
          paused={off.has(run.triggerId)}
          onOpen={props.onOpen}
          onCancel={props.onCancel}
        />
      ))}
    </ul>
  );

  return (
    <div
      data-testid="triggers-view"
      className="mx-auto flex h-full w-full max-w-3xl flex-col gap-4 overflow-hidden p-6"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-lg font-semibold">Triggers</h1>
        {triggers.length > 0 && (
          <Select
            value={triggerId ?? ALL}
            onValueChange={(value) => props.onSelectTrigger(value === ALL ? null : String(value))}
          >
            <SelectTrigger aria-label="Show runs of" className="h-8! w-48 max-w-full min-w-0">
              <SelectValue>
                <span className="truncate">{selected?.name ?? "All triggers"}</span>
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All triggers</SelectItem>
              {triggers.map((trigger) => (
                <SelectItem key={trigger.id} value={trigger.id}>
                  {trigger.enabled ? trigger.name : `${trigger.name} (off)`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Button variant="outline" size="sm" onClick={props.onManage}>
          Manage triggers
        </Button>
      </div>

      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}

      {runs && <Summary counts={counts} />}

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto">
        {runs === null ? (
          !error && <p className="py-8 text-center text-xs text-muted-foreground">Loading…</p>
        ) : runs.length === 0 && !failedOnly ? (
          <div className="flex flex-col items-center gap-3 py-12 text-center">
            <p className="text-sm text-muted-foreground">
              {triggers.length === 0
                ? "No triggers yet. A trigger starts an agent from a webhook, a new file, or a change on a page."
                : "No runs yet. They show up here as soon as a trigger fires."}
            </p>
            {triggers.length === 0 && (
              <Button size="sm" onClick={props.onManage}>
                Add a trigger
              </Button>
            )}
          </div>
        ) : (
          <>
            {active.length > 0 && <Section title="Now">{renderRuns(active)}</Section>}
            {queued.length > 0 && (
              <Section
                title="Queue"
                action={
                  <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setConfirmClear(true)}>
                    Clear queue
                  </Button>
                }
              >
                {renderRuns(queued)}
                {counts.queued > queued.length && (
                  <p className="px-2 pt-1 text-xs text-muted-foreground">and {counts.queued - queued.length} more</p>
                )}
              </Section>
            )}
            <Section
              title="Recent"
              action={
                <label className="flex items-center gap-2 pr-2 text-xs text-muted-foreground">
                  Failed only
                  <Switch checked={failedOnly} onCheckedChange={props.onFailedOnly} />
                </label>
              }
            >
              {finished.length > 0 ? (
                renderRuns(finished)
              ) : (
                <p className="px-2 py-3 text-xs text-muted-foreground">
                  {failedOnly ? "No failed runs." : "Nothing has finished yet."}
                </p>
              )}
            </Section>
          </>
        )}
      </div>

      <Dialog open={confirmClear} onOpenChange={setConfirmClear}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Clear the queue?</DialogTitle>
            <DialogDescription>
              {counts.queued === 1 ? "1 waiting event" : `${counts.queued} waiting events`}
              {selected ? ` from ${selected.name}` : ""} will never run. Active runs continue.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmClear(false)}>
              Keep them
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmClear(false);
                props.onClearQueue();
              }}
            >
              Clear queue
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Summary({ counts }: { counts: TriggerRunCounts }) {
  const parts = [
    { key: "running", text: `${counts.running} running`, className: "" },
    {
      key: "waiting",
      text: `${counts.waiting} ${counts.waiting === 1 ? "needs" : "need"} your answer`,
      className: counts.waiting > 0 ? "text-amber-600 dark:text-amber-400" : null,
    },
    { key: "queued", text: `${counts.queued} in queue`, className: "" },
    {
      key: "failed",
      text: `${counts.failed} failed in 24 hours`,
      className: counts.failed > 0 ? "text-destructive" : null,
    },
  ].filter((part) => part.className !== null);
  return (
    <p
      data-testid="triggers-summary"
      className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground tabular-nums"
    >
      {parts.map((part) => (
        <span key={part.key} className={part.className ?? ""}>
          {part.text}
        </span>
      ))}
    </p>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <div className="flex h-7 items-center justify-between">
        <h2 className="px-2 text-xs font-medium text-muted-foreground">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function describeTiming(run: TriggerRun, now: number, paused: boolean): string {
  const { label } = STATUS[run.status];
  const since = (from: number) => {
    const age = formatAge(from, now);
    return age === "now" ? "" : ` ${age}`;
  };
  if (run.status === "queued") {
    return paused ? "In queue, trigger is off" : `${label}${since(run.queuedAt)}`;
  }
  if (run.finishedAt === null) {
    return `${label}${since(run.startedAt ?? run.queuedAt)}`;
  }
  const age = formatAge(run.finishedAt, now);
  const ended = age === "now" ? `${label} just now` : `${label} ${age} ago`;
  const took = run.startedAt === null ? "now" : formatAge(run.startedAt, run.finishedAt);
  return took === "now" ? ended : `${ended}, took ${took}`;
}

function RunRow({
  run,
  now,
  paused,
  onOpen,
  onCancel,
}: {
  run: TriggerRun;
  now: number;
  paused: boolean;
  onOpen(run: TriggerRun): void;
  onCancel(run: TriggerRun): void;
}) {
  const status = STATUS[run.status];
  const cancelLabel = run.status === "queued" ? "Remove" : "Stop";
  const body = (
    <>
      <Icon icon={status.icon} aria-hidden className={`mt-0.5 size-4 shrink-0 ${status.className}`} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[13px]" dir="auto" title={run.label}>
          {run.label}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Icon icon={TRIGGER_TYPE_ICONS[run.triggerType]} aria-hidden className="size-3 shrink-0" />
          <span className="min-w-0 truncate">{run.triggerName}</span>
          <span className="shrink-0 tabular-nums">{describeTiming(run, now, paused)}</span>
        </span>
        {run.error && <span className="text-xs break-words text-destructive">{run.error}</span>}
      </span>
    </>
  );
  return (
    <li
      data-testid="trigger-run"
      data-status={run.status}
      className="flex items-center gap-2 rounded-md pr-2 hover:bg-accent/40"
    >
      {run.sessionId ? (
        <button
          type="button"
          title="Open chat"
          className="flex min-w-0 flex-1 items-start gap-2.5 rounded-md px-2 py-2 text-start outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={() => onOpen(run)}
        >
          {body}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-start gap-2.5 px-2 py-2">{body}</div>
      )}
      {run.finishedAt === null && (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 px-2 text-xs"
          aria-label={`${cancelLabel} ${run.label}`}
          onClick={() => onCancel(run)}
        >
          {cancelLabel}
        </Button>
      )}
    </li>
  );
}
