import type { ArgosBridge } from "@argos/shared-contracts/bridge";
import { daemonCollectIssueReportRoute } from "@argos/shared-contracts/routes";
import type { IssueReport } from "@argos/shared-contracts/routes";
import { getArgosBridge } from "./core";

export function createDiagnosticsClient(bridge: ArgosBridge = getArgosBridge()) {
  /** Redacted facts about a failure, collected on the daemon that ran it (local or remote). */
  async function collectIssueReport(input: { sessionId?: string; messageId?: string }): Promise<IssueReport> {
    const result = await bridge.invoke(daemonCollectIssueReportRoute.name, input);
    return result.report;
  }

  return { collectIssueReport };
}
