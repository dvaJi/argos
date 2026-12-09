import { createDiagnosticsClient } from "#api/DiagnosticsClient";
import { draftStore, seedNewThreadComposer } from "./draft";
import { closeIssueReport } from "./issueReport";
import type { IssueReportTarget } from "./issueReport";
import { pageRouterStore } from "./pageRouter";
import { selectProject } from "./project";
import { startNewConversation } from "./session";

const diagnosticsClient = createDiagnosticsClient();

/**
 * Agent-assisted triage: the daemon writes a folder with the playbook, context
 * and a redacted log copy on its own machine (remote included); a new chat
 * opens in that folder with the starter message typed in, so the user picks
 * any agent, adds detail and sends.
 */
export async function startAgentTriage(target: IssueReportTarget & { description?: string } = {}): Promise<void> {
  let prepared: { dir: string; seedMessage: string };
  try {
    prepared = await diagnosticsClient.prepareTriage({
      sessionId: target.sessionId,
      messageId: target.messageId,
      description: target.description,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `This machine's Argos daemon could not prepare a triage session (${reason}). It may be older than the app; update it and try again.`,
      { cause: error },
    );
  }

  closeIssueReport();
  selectProject(prepared.dir, "manual");
  seedNewThreadComposer(prepared.seedMessage);
  await startNewConversation({ refresh: true });
  if (pageRouterStore.state.route.name !== "newThread") {
    // No new chat opened (e.g. no agent available): don't leave the seed for an unrelated chat later.
    draftStore.setState((s) => ({ ...s, pendingComposerSeed: null }));
    throw new Error("Could not open a new chat for triage. Check that an agent is available.");
  }
}
