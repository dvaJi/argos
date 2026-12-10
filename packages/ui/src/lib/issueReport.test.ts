import { describe, expect, it } from "vitest";
import type { IssueReport } from "@argos/shared-contracts/routes";
import {
  DEFAULT_SELECTION,
  MAX_ISSUE_URL_LENGTH,
  buildFallbackReport,
  buildIssueDraft,
  buildIssueUrl,
  formatIssueMarkdown,
} from "./issueReport";

const client = { client: "desktop app", machine: "remote" as const };

function makeReport(overrides: Partial<IssueReport> = {}): IssueReport {
  return {
    generatedAt: 0,
    environment: {
      daemonVersion: "0.11.0",
      installKind: "standalone",
      os: "linux 6.8.0",
      arch: "x64",
      runtime: "bun 1.4.4",
      uptimeSeconds: 600,
      logFile: "~/.argos-daemon/logs/daemon.log",
    },
    session: { agentId: "command-code", providerId: "acp", modelId: "command-code", status: "error" },
    error: {
      message: "POST /v1/generate → 500 error: Something unexpected happened.",
      details: "code: -32603",
      occurredAt: 1_700_000_000_000,
    },
    prompt: "update the docs",
    logs: [{ ts: 1_700_000_000_000, level: "error", text: "[acp] turn failed" }],
    ...overrides,
  };
}

describe("buildIssueDraft", () => {
  it("titles the issue from the error when there is no description", () => {
    const draft = buildIssueDraft(makeReport(), { description: "", selection: DEFAULT_SELECTION, client });
    expect(draft.title).toBe("command-code: POST /v1/generate → 500 error: Something unexpected happened.");
    expect(draft.fields.prompt).toBeUndefined();
    expect(draft.fields.environment).toContain("- Machine: remote");
    expect(draft.fields.logs).toContain("ERROR [acp] turn failed");
  });

  it("leaves deselected error and agent text out of the URL", () => {
    const draft = buildIssueDraft(makeReport(), {
      description: "",
      selection: { ...DEFAULT_SELECTION, error: false, environment: false },
      client,
    });
    const { url } = buildIssueUrl(draft);
    expect(draft.title).toBe("");
    expect(draft.fields.error).toBeUndefined();
    expect(url).not.toContain("command-code");
  });

  it("uses the first description line as the title and honours the selection", () => {
    const draft = buildIssueDraft(makeReport(), {
      description: "Command Code fails on every prompt\nmore context",
      selection: { environment: false, error: true, logs: false, prompt: true },
      client,
    });
    expect(draft.title).toBe("Command Code fails on every prompt");
    expect(Object.keys(draft.fields).sort()).toEqual(["error", "prompt", "what-happened"]);
  });
});

describe("formatIssueMarkdown", () => {
  it("fences logs with a fence longer than any backticks inside", () => {
    const report = makeReport({ logs: [{ ts: 0, level: "info", text: "has ``` inside" }] });
    const markdown = formatIssueMarkdown(
      buildIssueDraft(report, { description: "x", selection: DEFAULT_SELECTION, client }),
    );
    expect(markdown).toContain("### Daemon logs\n\n````\n");
  });
});

describe("buildIssueUrl", () => {
  it("prefills the template fields", () => {
    const draft = buildIssueDraft(makeReport(), { description: "broken", selection: DEFAULT_SELECTION, client });
    const { url, omitted } = buildIssueUrl(draft);
    const params = new URL(url).searchParams;
    expect(url.startsWith("https://github.com/dvaJi/argos/issues/new?")).toBe(true);
    expect(params.get("template")).toBe("report.yml");
    expect(params.get("what-happened")).toBe("broken");
    expect(params.get("logs")).toContain("[acp] turn failed");
    expect(omitted).toEqual([]);
  });

  it("drops logs first when the link would be too long", () => {
    const logs = Array.from({ length: 400 }, (_, index) => ({
      ts: 0,
      level: "info" as const,
      text: `line ${index} ${"x".repeat(40)}`,
    }));
    const draft = buildIssueDraft(makeReport({ logs }), {
      description: "broken",
      selection: DEFAULT_SELECTION,
      client,
    });
    const { url, omitted } = buildIssueUrl(draft);
    expect(url.length).toBeLessThanOrEqual(MAX_ISSUE_URL_LENGTH);
    expect(omitted).toEqual(["logs"]);
    expect(new URL(url).searchParams.get("error")).toContain("500");
  });
});

describe("buildFallbackReport", () => {
  it("keeps the visible error reportable when the daemon cannot collect a report", () => {
    const draft = buildIssueDraft(buildFallbackReport("POST /v1/generate → 500 password=123456"), {
      description: "",
      selection: DEFAULT_SELECTION,
      client,
    });
    expect(draft.title).toBe("POST /v1/generate → 500 password=<redacted>");
    expect(draft.fields.environment).toContain("Argos daemon: unknown");
    expect(draft.fields.environment).not.toContain("OS:");
    expect(draft.fields.logs).toBeUndefined();
  });
});
