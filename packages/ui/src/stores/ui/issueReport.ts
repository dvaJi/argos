import { Store } from "@tanstack/store";
import { useSelector } from "@tanstack/react-store";

/** What the issue report dialog is about. Both ids are optional: without a message it reports recent logs only. */
export interface IssueReportTarget {
  sessionId?: string;
  messageId?: string;
  /** The error as shown in the app; used when the daemon is too old to collect a report. */
  errorText?: string;
}

interface IssueReportState {
  open: boolean;
  target: IssueReportTarget;
  /** Bumped on every open so the dialog body remounts with fresh state. */
  requestId: number;
}

export const issueReportStore = new Store<IssueReportState>({ open: false, target: {}, requestId: 0 });

export function openIssueReport(target: IssueReportTarget = {}): void {
  issueReportStore.setState((prev) => ({ open: true, target, requestId: prev.requestId + 1 }));
}

export function closeIssueReport(): void {
  issueReportStore.setState((prev) => ({ ...prev, open: false }));
}

export function useIssueReportState(): IssueReportState {
  return useSelector(issueReportStore);
}

/**
 * Start agent triage for a target. Loaded on demand: triage pulls in the
 * session store, which the report dialog otherwise doesn't need.
 */
export async function startAgentTriageLazy(target: IssueReportTarget & { description?: string }): Promise<void> {
  const { startAgentTriage } = await import("./triage");
  await startAgentTriage(target);
}
