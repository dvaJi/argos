import { useEffect, useState } from "react";
import { Icon } from "@iconify/react";
import type { IssueReport } from "@argos/shared-contracts/routes";
import { readWorkspaceConfig } from "@argos/shared/workspaceConfig";
import { Button } from "#shadcn/components/ui/button";
import { Checkbox } from "#shadcn/components/ui/checkbox";
import { Textarea } from "#shadcn/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#shadcn/components/ui/dialog";
import { createDiagnosticsClient } from "#api/DiagnosticsClient";
import { openRuntimeExternal } from "#api/runtime";
import { isBrowserMode } from "#api/runtimeKind";
import { useToast } from "#/components/use-toast";
import { closeIssueReport, startAgentTriageLazy, useIssueReportState } from "#/stores/ui/issueReport";
import type { IssueReportTarget } from "#/stores/ui/issueReport";
import {
  DEFAULT_SELECTION,
  buildFallbackReport,
  buildIssueDraft,
  buildIssueUrl,
  formatIssueMarkdown,
} from "#/lib/issueReport";
import type { IssueClientInfo, IssueReportSection, IssueReportSelection } from "#/lib/issueReport";

const diagnosticsClient = createDiagnosticsClient();

function describeClient(): IssueClientInfo {
  if (isBrowserMode()) {
    const host = window.location.hostname;
    return { client: "browser", machine: host === "localhost" || host === "127.0.0.1" ? "local" : "remote" };
  }
  const config = readWorkspaceConfig();
  const active = config.workspaces.find((workspace) => workspace.id === config.activeWorkspaceId);
  return { client: "desktop app", machine: active?.mode === "remote" ? "remote" : "local" };
}

const SECTION_LABELS: Record<IssueReportSection, { label: string; hint: string }> = {
  environment: { label: "Environment", hint: "Versions, OS, agent and model" },
  error: { label: "Error details", hint: "Message, error code, agent stderr, stack" },
  logs: { label: "Daemon logs", hint: "Lines around the failure" },
  prompt: { label: "Your prompt", hint: "The message that triggered it; may contain private work" },
};

/**
 * Collects a redacted report from the daemon that ran the failed turn (works
 * for remote machines, whose logs the user can't otherwise reach), lets the
 * user pick what to share, then copies it or opens a prefilled GitHub issue.
 * Nothing is sent anywhere until the user clicks.
 */
export function IssueReportDialog() {
  const { open, target, requestId } = useIssueReportState();
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) {
          closeIssueReport();
        }
      }}
    >
      <DialogContent className="sm:max-w-2xl max-h-[85vh] grid-rows-[auto_minmax(0,1fr)_auto]">
        {/* Keyed per open so every report starts from fresh state. */}
        <IssueReportBody key={requestId} target={target} />
      </DialogContent>
    </Dialog>
  );
}

function IssueReportBody({
  target,
  initialReport = null,
}: {
  target: IssueReportTarget;
  /** Skips the daemon call; used by previews and tests. */
  initialReport?: IssueReport | null;
}) {
  const { toast } = useToast();
  const [report, setReport] = useState<IssueReport | null>(initialReport);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [description, setDescription] = useState("");
  const [selection, setSelection] = useState<IssueReportSelection>(DEFAULT_SELECTION);
  const [client] = useState(describeClient);

  useEffect(() => {
    if (initialReport) {
      return;
    }
    let cancelled = false;
    diagnosticsClient
      .collectIssueReport(target)
      .then((next) => {
        if (!cancelled) {
          setReport(next);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          // Still let the user report what they saw; only logs and versions are missing.
          setLoadError(error instanceof Error ? error.message : String(error));
          setReport(buildFallbackReport(target.errorText));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [target, initialReport]);

  const draft = report ? buildIssueDraft(report, { description, selection, client }) : null;
  const markdown = draft ? formatIssueMarkdown(draft) : "";

  const available: Record<IssueReportSection, boolean> = {
    environment: true,
    error: Boolean(report?.error),
    logs: (report?.logs.length ?? 0) > 0,
    prompt: Boolean(report?.prompt),
  };

  const copyMarkdown = async (): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(markdown);
      return true;
    } catch {
      return false;
    }
  };

  const handleCopy = async () => {
    const copied = await copyMarkdown();
    toast({
      title: copied ? "Report copied" : "Could not copy the report",
      description: copied ? "Paste it into a GitHub issue or send it to whoever is helping you." : undefined,
      variant: copied ? undefined : "destructive",
    });
  };

  const handleOpenIssue = async () => {
    if (!draft) {
      return;
    }
    const { url, omitted } = buildIssueUrl(draft);
    if (omitted.length > 0) {
      const copied = await copyMarkdown();
      toast({
        title: copied ? "Full report copied" : "Some sections were left out",
        description: copied
          ? `The issue link was too long, so ${omitted.join(", ")} were left out of it. Paste the full report into the issue.`
          : `The issue link was too long, so ${omitted.join(", ")} were left out. Use Copy report and paste it into the issue.`,
      });
    }
    await openRuntimeExternal(url).catch(() => {
      window.open(url, "_blank", "noopener,noreferrer");
    });
  };

  const [startingTriage, setStartingTriage] = useState(false);
  const handleTriage = () => {
    setStartingTriage(true);
    startAgentTriageLazy({ ...target, description }).catch((error: unknown) => {
      setStartingTriage(false);
      toast({
        title: "Could not start triage",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    });
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Report an issue</DialogTitle>
        <DialogDescription>
          Collected from the {client.machine === "remote" ? "remote machine" : "local daemon"}. API keys, tokens, home
          paths and private hosts are removed. Review it before sharing; nothing is sent until you choose.
        </DialogDescription>
      </DialogHeader>

      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto pr-1">
        <Textarea
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="What were you doing, and what did you expect? The first line becomes the issue title."
          className="min-h-20 resize-y"
        />

        <div className="grid gap-2 sm:grid-cols-2">
          {(Object.keys(SECTION_LABELS) as Array<IssueReportSection>).map((section) => {
            const enabled = available[section];
            const id = `issue-report-${section}`;
            return (
              <label
                key={section}
                htmlFor={id}
                className={`flex items-start gap-2.5 rounded-lg border border-border/60 px-3 py-2 ${
                  enabled ? "cursor-pointer hover:bg-muted/40" : "opacity-50"
                }`}
              >
                <Checkbox
                  id={id}
                  className="mt-0.5"
                  checked={enabled && selection[section]}
                  disabled={!enabled}
                  onCheckedChange={(checked) => setSelection((prev) => ({ ...prev, [section]: checked === true }))}
                />
                <span className="flex flex-col">
                  <span className="text-sm font-medium">
                    {SECTION_LABELS[section].label}
                    {section === "logs" && report ? (
                      <span className="ml-1 font-normal text-muted-foreground">({report.logs.length} lines)</span>
                    ) : null}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {enabled ? SECTION_LABELS[section].hint : "Nothing to include"}
                  </span>
                </span>
              </label>
            );
          })}
        </div>

        <div className="flex min-h-0 flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Preview</span>
          {loadError ? (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
              This machine&apos;s daemon couldn&apos;t collect logs ({loadError}). It may be older than this app; update
              it to attach logs and versions. You can still report the error below.
            </div>
          ) : null}
          {report ? (
            <pre className="max-h-72 overflow-auto rounded-lg border border-border/60 bg-muted/30 p-3 font-mono text-[11px] leading-normal whitespace-pre-wrap break-words">
              {draft?.title && `Title: ${draft.title}\n\n`}
              {markdown || "Nothing selected."}
            </pre>
          ) : (
            <div className="flex items-center gap-2 rounded-lg border border-border/60 px-3 py-6 text-xs text-muted-foreground">
              <Icon icon="lucide:loader-circle" className="size-3.5 animate-spin" />
              Collecting logs and error details…
            </div>
          )}
        </div>
      </div>

      <DialogFooter>
        <Button
          variant="ghost"
          className="sm:mr-auto"
          // Triage needs a daemon that can write the triage folder; old daemons fail the report call too.
          disabled={!report || Boolean(loadError) || startingTriage}
          title="Open a chat where an agent investigates this on the machine it happened, then helps file the issue"
          onClick={handleTriage}
        >
          <Icon
            icon={startingTriage ? "lucide:loader-circle" : "lucide:stethoscope"}
            className={startingTriage ? "size-3.5 animate-spin" : "size-3.5"}
          />
          Triage with an agent
        </Button>
        <Button variant="outline" disabled={!report} onClick={() => void handleCopy()}>
          <Icon icon="lucide:copy" className="size-3.5" />
          Copy report
        </Button>
        <Button disabled={!report} onClick={() => void handleOpenIssue()}>
          <Icon icon="lucide:github" className="size-3.5" />
          Open GitHub issue
        </Button>
      </DialogFooter>
    </>
  );
}
