import { redactText } from "@argos/shared/lib/redactDiagnostics";
import type { IssueReport } from "@argos/shared-contracts/routes";

const ISSUE_REPO_URL = "https://github.com/dvaJi/argos";
/** Must match `.github/ISSUE_TEMPLATE/report.yml`, including its field ids. */
const ISSUE_TEMPLATE_FILE = "report.yml";
/** GitHub rejects or truncates very long prefill URLs; stay well under its limit. */
export const MAX_ISSUE_URL_LENGTH = 6000;

export type IssueReportSection = "environment" | "error" | "logs" | "prompt";

export type IssueReportSelection = Record<IssueReportSection, boolean>;

/** The prompt is the user's own work and can be private, so it starts unticked. */
export const DEFAULT_SELECTION: IssueReportSelection = { environment: true, error: true, logs: true, prompt: false };

export interface IssueClientInfo {
  /** "desktop app" or "browser". */
  client: string;
  /** Whether the daemon that failed is this computer or a remote machine. */
  machine: "local" | "remote";
}

export interface IssueDraft {
  title: string;
  /** Template field id → value; empty fields are left out. */
  fields: Record<string, string>;
}

function fence(text: string, lang = ""): string {
  // Longer fence than any backtick run inside, so pasted output cannot close it early.
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const marks = "`".repeat(longest + 1);
  return `${marks}${lang}\n${text}\n${marks}`;
}

function formatLogLines(report: IssueReport): string {
  return report.logs
    .map((line) => `${new Date(line.ts).toISOString()} ${line.level.toUpperCase().padEnd(5)} ${line.text}`)
    .join("\n");
}

const UNKNOWN = "unknown";

function formatEnvironment(report: IssueReport, client: IssueClientInfo): string {
  const env = report.environment;
  const lines =
    env.daemonVersion === UNKNOWN
      ? [
          "- Argos daemon: unknown (it could not collect a report; probably older than the app)",
          `- Machine: ${client.machine}`,
          `- Client: ${client.client}`,
        ]
      : [
          `- Argos daemon: ${env.daemonVersion} (${env.installKind})`,
          `- Machine: ${client.machine}`,
          `- Client: ${client.client}`,
          `- OS: ${env.os} (${env.arch})`,
          `- Runtime: ${env.runtime}`,
          `- Daemon uptime: ${Math.round(env.uptimeSeconds / 60)} min`,
        ];
  if (report.session) {
    const { agentId, providerId, modelId } = report.session;
    lines.push(`- Agent: ${agentId ?? "unknown"}`);
    if (providerId || modelId) {
      lines.push(`- Provider / model: ${providerId ?? "?"} / ${modelId ?? "?"}`);
    }
  }
  return lines.join("\n");
}

function formatError(report: IssueReport): string {
  if (!report.error) {
    return "";
  }
  const parts = [fence(report.error.message)];
  if (report.error.occurredAt) {
    parts.push(`Occurred at ${new Date(report.error.occurredAt).toISOString()}`);
  }
  if (report.error.details && report.error.details.trim() !== report.error.message.trim()) {
    parts.push(`<details><summary>Details</summary>\n\n${fence(report.error.details)}\n\n</details>`);
  }
  return parts.join("\n\n");
}

function buildIssueTitle(report: IssueReport, description: string, selection: IssueReportSelection): string {
  const firstLine = description.trim().split("\n")[0]?.trim();
  if (firstLine) {
    return firstLine.slice(0, 100);
  }
  if (selection.error && report.error) {
    const agent = selection.environment && report.session?.agentId ? `${report.session.agentId}: ` : "";
    return `${agent}${report.error.message.split("\n")[0]}`.slice(0, 100);
  }
  return "";
}

export function buildIssueDraft(
  report: IssueReport,
  options: { description: string; selection: IssueReportSelection; client: IssueClientInfo },
): IssueDraft {
  const { description, selection, client } = options;
  const fields: Record<string, string> = {};
  if (description.trim()) {
    fields["what-happened"] = description.trim();
  }
  if (selection.error && report.error) {
    fields.error = formatError(report);
  }
  if (selection.environment) {
    fields.environment = formatEnvironment(report, client);
  }
  if (selection.prompt && report.prompt) {
    fields.prompt = report.prompt;
  }
  if (selection.logs && report.logs.length > 0) {
    fields.logs = formatLogLines(report);
  }
  return { title: buildIssueTitle(report, description, selection), fields };
}

const SECTION_HEADINGS: Array<[string, string, boolean]> = [
  ["what-happened", "What happened", false],
  ["error", "Error", false],
  ["environment", "Environment", false],
  ["prompt", "Prompt", true],
  ["logs", "Daemon logs", true],
];

/** The whole report as Markdown, for copying or pasting into an issue. */
export function formatIssueMarkdown(draft: IssueDraft): string {
  const sections = SECTION_HEADINGS.flatMap(([id, heading, fenced]) => {
    const value = draft.fields[id];
    if (!value) {
      return [];
    }
    return [`### ${heading}\n\n${fenced ? fence(value) : value}`];
  });
  return sections.join("\n\n");
}

/**
 * A prefilled "new issue" URL. Fields that would push it past
 * {@link MAX_ISSUE_URL_LENGTH} are dropped (logs first) and listed in
 * `omitted`, so the UI can copy the full report for the user to paste.
 */
export function buildIssueUrl(draft: IssueDraft): { url: string; omitted: Array<string> } {
  const build = (fields: Record<string, string>) => {
    const params = new URLSearchParams({ template: ISSUE_TEMPLATE_FILE });
    if (draft.title) {
      params.set("title", draft.title);
    }
    for (const [id, value] of Object.entries(fields)) {
      params.set(id, value);
    }
    return `${ISSUE_REPO_URL}/issues/new?${params.toString()}`;
  };

  const fields = { ...draft.fields };
  const omitted: Array<string> = [];
  for (const id of ["logs", "prompt", "error", "environment", "what-happened"]) {
    if (build(fields).length <= MAX_ISSUE_URL_LENGTH) {
      break;
    }
    if (fields[id] !== undefined) {
      delete fields[id];
      omitted.push(id);
    }
  }
  return { url: build(fields), omitted };
}

/**
 * Stand-in report when the daemon cannot collect one (it predates
 * `daemon.collectIssueReport`, or is unreachable). Keeps the error the user is
 * looking at reportable, without logs.
 */
export function buildFallbackReport(errorText: string | undefined, now = Date.now()): IssueReport {
  return {
    generatedAt: now,
    environment: {
      daemonVersion: UNKNOWN,
      installKind: "source",
      os: UNKNOWN,
      arch: UNKNOWN,
      runtime: UNKNOWN,
      uptimeSeconds: 0,
      logFile: null,
    },
    session: null,
    error: errorText ? { message: redactText(errorText), details: null, occurredAt: null } : null,
    prompt: null,
    logs: [],
  };
}
