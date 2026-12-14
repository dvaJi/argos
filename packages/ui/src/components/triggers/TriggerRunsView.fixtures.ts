import type { TriggerRun } from "@argos/shared/triggers";
import { edge } from "#/storybook/edgeCases";
import type { TriggerRunsViewProps } from "./TriggerRunsView";

const NOW = Date.UTC(2026, 0, 15, 12);
const MINUTE = 60_000;
const ago = (minutes: number) => NOW - minutes * MINUTE;

const triggers: TriggerRunsViewProps["triggers"] = [
  { id: "fix", name: "Fix labelled issues", type: "webhook", enabled: true },
  { id: "triage", name: "Triage new issues", type: "webhook", enabled: true },
  { id: "invoices", name: "Read invoices", type: "folder", enabled: false },
];

let nextId = 0;
function run(status: TriggerRun["status"], label: string, patch: Partial<TriggerRun> = {}): TriggerRun {
  nextId += 1;
  const started = status !== "queued";
  const finished = status === "done" || status === "failed" || status === "cancelled";
  return {
    id: `run-${nextId}`,
    triggerId: "fix",
    triggerName: "Fix labelled issues",
    triggerType: "webhook",
    status,
    label,
    sessionId: started ? `session-${nextId}` : null,
    error: null,
    queuedAt: ago(40),
    startedAt: started ? ago(30) : null,
    finishedAt: finished ? ago(12) : null,
    ...patch,
  };
}
const triage = { triggerId: "triage", triggerName: "Triage new issues" };
const invoices = { triggerId: "invoices", triggerName: "Read invoices", triggerType: "folder" as const };

const base: TriggerRunsViewProps = {
  runs: [],
  counts: { running: 0, waiting: 0, queued: 0, failed: 0 },
  triggers,
  triggerId: null,
  failedOnly: false,
  now: NOW,
  error: null,
  onSelectTrigger: () => undefined,
  onFailedOnly: () => undefined,
  onOpen: () => undefined,
  onCancel: () => undefined,
  onClearQueue: () => undefined,
  onManage: () => undefined,
};

export const triggerRunsViewFixtures = {
  ideal: {
    ...base,
    counts: { running: 2, waiting: 1, queued: 3, failed: 1 },
    runs: [
      run("running", "#181 Opening a large diff freezes the app (labeled)", { startedAt: ago(14) }),
      run("waiting", "#164 Workspace viewer loses scroll position (labeled)", { startedAt: ago(9) }),
      run("starting", "#190 Webhook URL is missing on Linux (opened)", {
        ...triage,
        startedAt: ago(0),
        sessionId: null,
      }),
      run("queued", "#158 Dark theme flashes on startup (labeled)", { queuedAt: ago(8) }),
      run("queued", "#171 Skills list shows backups (labeled)", { queuedAt: ago(3) }),
      run("queued", "invoice-2026-01.pdf", { ...invoices, queuedAt: ago(55) }),
      run("done", "#189 Add a Spanish translation (opened)", { ...triage, startedAt: ago(25), finishedAt: ago(22) }),
      run("failed", "#155 Update the Electron version (labeled)", {
        startedAt: ago(96),
        finishedAt: ago(70),
        error: "The agent stopped with an error. Open the chat for details.",
      }),
      run("cancelled", "#149 Rewrite the settings page (labeled)", { startedAt: ago(200), finishedAt: ago(188) }),
      run("done", "#150 Typo in the trigger guide (labeled)", { startedAt: ago(1500), finishedAt: ago(1494) }),
    ],
  },
  noTriggers: { ...base, triggers: [] },
  noRuns: base,
  loading: { ...base, runs: null },
  loadFailed: { ...base, runs: null, triggers: [], error: "Could not load runs: the server did not answer." },
  onlyFailedNone: { ...base, failedOnly: true },
  firstRun: {
    ...base,
    counts: { running: 1, waiting: 0, queued: 0, failed: 0 },
    runs: [run("running", "#12 Crash on start (opened)", { startedAt: NOW })],
  },
  longQueue: {
    ...base,
    triggerId: "fix",
    counts: { running: 1, waiting: 2, queued: 187, failed: 41 },
    runs: [
      run("running", "#1 First (labeled)"),
      ...Array.from({ length: 6 }, (_, index) => run("queued", `#${index + 2} Waiting issue (labeled)`)),
    ],
  },
  hostileText: {
    ...base,
    triggers: [{ id: "fix", name: edge.longText(120), type: "webhook", enabled: true }],
    triggerId: "fix",
    runs: [
      run("running", edge.unbreakable, { triggerName: edge.longText(120) }),
      run("failed", edge.rtl, { error: `${edge.longPath} ${edge.unbreakable}` }),
      run("done", edge.emojiAndCjk),
    ],
    counts: { running: 1, waiting: 0, queued: 0, failed: 1 },
  },
} satisfies Record<string, TriggerRunsViewProps>;
