import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { TriggerRecord, TriggerRun, TriggerRunCounts } from "@argos/shared/triggers";
import { createTriggersClient } from "#api/TriggersClient";
import { useToast } from "#/components/use-toast";
import TriggerRunsView from "#/components/triggers/TriggerRunsView";
import { selectSession, sessionStore } from "#/stores/ui/session";

const triggersClient = createTriggersClient();
const NO_COUNTS: TriggerRunCounts = { running: 0, waiting: 0, queued: 0, failed: 0 };
/** A burst of events publishes one update each; they share a reload. */
const RELOAD_DELAY_MS = 250;
const CLOCK_MS = 30_000;

interface Loaded {
  runs: Array<TriggerRun>;
  counts: TriggerRunCounts;
  triggers: Array<TriggerRecord>;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Live list of trigger runs; `TriggerRunsView` draws it. */
export default function TriggersView() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const [triggerId, setTriggerId] = useState<string | null>(null);
  const [failedOnly, setFailedOnly] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const reloadRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Answers can arrive out of order; only the newest request may draw.
    let latest = 0;
    const load = () => {
      latest += 1;
      const request = latest;
      const isStale = () => cancelled || request !== latest;
      Promise.all([
        triggersClient.listRuns({ ...(triggerId && { triggerId }), ...(failedOnly && { failedOnly }) }),
        triggersClient.list(),
      ])
        .then(([{ runs, counts }, triggers]) => {
          if (!isStale()) {
            setLoaded({ runs, counts, triggers });
            setNow(Date.now());
            setError(null);
          }
        })
        .catch((loadError: unknown) => {
          if (!isStale()) {
            setError(`Could not load runs: ${messageOf(loadError)}`);
          }
        });
    };
    const schedule = () => {
      // Not `??=`: React Compiler skips components that use it.
      if (timer === null) {
        timer = setTimeout(() => {
          timer = null;
          load();
        }, RELOAD_DELAY_MS);
      }
    };
    reloadRef.current = schedule;
    load();
    const unsubscribe = triggersClient.onUpdated(schedule);
    // Reloading with the clock also recovers from updates missed while disconnected.
    const clock = setInterval(load, CLOCK_MS);
    return () => {
      cancelled = true;
      unsubscribe();
      clearInterval(clock);
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [triggerId, failedOnly]);

  const act = async (title: string, action: Promise<unknown>) => {
    try {
      await action;
    } catch (actionError) {
      toast({ title, description: messageOf(actionError), variant: "destructive" });
    }
    reloadRef.current();
  };

  const open = async (run: TriggerRun) => {
    if (!run.sessionId) {
      return;
    }
    await selectSession(run.sessionId);
    // selectSession reports a missing chat through its store instead of throwing.
    const failure = sessionStore.state.error;
    if (failure) {
      toast({ title: "Could not open the chat", description: failure, variant: "destructive" });
      return;
    }
    await navigate({ to: "/chat" });
  };

  return (
    <TriggerRunsView
      runs={loaded?.runs ?? null}
      counts={loaded?.counts ?? NO_COUNTS}
      triggers={loaded?.triggers ?? []}
      triggerId={triggerId}
      failedOnly={failedOnly}
      now={now}
      error={error}
      onSelectTrigger={setTriggerId}
      onFailedOnly={setFailedOnly}
      onOpen={(run) => void open(run)}
      onCancel={(run) => void act("Could not stop the run", triggersClient.cancelRun(run.id))}
      onClearQueue={() => void act("Could not clear the queue", triggersClient.clearQueue(triggerId ?? undefined))}
      onManage={() => void navigate({ to: "/settings/triggers" })}
    />
  );
}
