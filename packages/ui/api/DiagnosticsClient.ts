import type { ArgosBridge } from "@argos/shared-contracts/bridge";
import { daemonCollectIssueReportRoute, daemonPrepareTriageRoute } from "@argos/shared-contracts/routes";
import type { IssueReport } from "@argos/shared-contracts/routes";
import { getArgosBridge } from "./core";

export function createDiagnosticsClient(bridge: ArgosBridge = getArgosBridge()) {
  /** Redacted facts about a failure, collected on the daemon that ran it (local or remote). */
  async function collectIssueReport(input: { sessionId?: string; messageId?: string }): Promise<IssueReport> {
    const result = await bridge.invoke(daemonCollectIssueReportRoute.name, input);
    return result.report;
  }

  /** Writes a triage folder on the daemon's machine; returns it and the message to start the agent chat with. */
  async function prepareTriage(input: {
    sessionId?: string;
    messageId?: string;
    description?: string;
  }): Promise<{ dir: string; seedMessage: string }> {
    return bridge.invoke(daemonPrepareTriageRoute.name, input);
  }

  return { collectIssueReport, prepareTriage };
}
