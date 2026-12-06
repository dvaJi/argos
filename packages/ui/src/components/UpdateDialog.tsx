import { useEffect } from "react";
import type { ReactNode } from "react";
import { Icon } from "@iconify/react";
import { Button } from "#shadcn/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#shadcn/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "#shadcn/components/ui/table";
import {
  refreshUpdates,
  resetRunStates,
  rowHasUpdates,
  rowIsActionable,
  runAllUpdates,
  useUpdateCenter,
} from "#/stores/updateCenter";
import type { MachineUpdateRow } from "#/stores/updateCenter";

interface UpdateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function ArgosNote({ argos }: { argos: NonNullable<MachineUpdateRow["argos"]> }) {
  const className = "text-[11px] text-muted-foreground";
  if (argos.kind === "app") {
    const text =
      argos.phase === "downloading"
        ? `Downloading${argos.progressPercent !== null ? ` ${argos.progressPercent}%` : "…"}`
        : argos.phase === "ready"
          ? "Downloaded · restarts last"
          : "This app · restarts last";
    return <span className={className}>{text}</span>;
  }
  if (argos.legacy) {
    return (
      <span className={className}>
        Run <code className="font-mono">argos-daemon update</code> on it once
      </span>
    );
  }
  if (!argos.canSelfUpdate) {
    return (
      <span className={className}>
        {argos.releaseUrl ? (
          <a href={argos.releaseUrl} target="_blank" rel="noreferrer" className="text-primary hover:underline">
            Update manually
          </a>
        ) : (
          "Update manually"
        )}
      </span>
    );
  }
  if (!argos.supervised) {
    return <span className={className}>Needs a manual restart</span>;
  }
  return null;
}

function ArgosCell({ row }: { row: MachineUpdateRow }) {
  const argos = row.argos;
  if (!argos?.hasUpdate) {
    return <span className="text-muted-foreground">Up to date</span>;
  }

  return (
    <div className="flex flex-col">
      <span className="font-mono text-xs">
        {argos.currentVersion ? `v${argos.currentVersion} → ` : ""}v{argos.latestVersion}
      </span>
      <ArgosNote argos={argos} />
    </div>
  );
}

function AgentsCell({ row }: { row: MachineUpdateRow }) {
  if (row.agents.length === 0) {
    return <span className="text-muted-foreground">—</span>;
  }
  return (
    <div className="flex flex-col gap-0.5">
      {row.agents.map((agent) => (
        <span key={agent.id} className="text-xs">
          {agent.name}{" "}
          <span className="font-mono text-[11px] text-muted-foreground">
            {agent.fromVersion ? `v${agent.fromVersion} → ` : ""}v{agent.toVersion}
          </span>
        </span>
      ))}
    </div>
  );
}

function StatusCell({ row }: { row: MachineUpdateRow }) {
  const run = row.run;
  if (run.state === "idle") {
    return null;
  }
  if (run.state === "running") {
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon icon="lucide:loader-2" className="h-3.5 w-3.5 shrink-0 animate-spin" />
        {run.step}
      </span>
    );
  }
  if (run.state === "done") {
    return (
      <span className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <Icon icon="lucide:check" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-green-500" />
        {run.message ?? "Updated"}
      </span>
    );
  }
  return (
    <span className="flex items-start gap-1.5 whitespace-pre-line text-xs text-destructive">
      <Icon icon="lucide:circle-alert" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      {run.message}
    </span>
  );
}

/** Everything the dialog shows, derived from the update-center rows. */
type DialogModel = {
  visibleRows: Array<MachineUpdateRow>;
  offline: Array<MachineUpdateRow>;
  /** At least one row has something "Update" can change. */
  canUpdate: boolean;
  /** A row has run before (or is running), so the Status column is worth showing. */
  showStatus: boolean;
  /** A run ended (some row finished or failed) and none is in progress. */
  finished: boolean;
  title: string;
  summary: string;
};

function deriveDialogModel(rows: Array<MachineUpdateRow>, running: boolean): DialogModel {
  const actionable = rows.filter(rowIsActionable);
  const visibleRows = rows.filter((row) => rowHasUpdates(row) || row.run.state !== "idle");
  const agentCount = visibleRows.reduce((sum, row) => sum + row.agents.length, 0);
  const latestArgos = visibleRows.find((row) => row.argos?.hasUpdate)?.argos?.latestVersion ?? null;
  return {
    visibleRows,
    offline: rows.filter((row) => !row.online),
    canUpdate: actionable.length > 0,
    showStatus: rows.some((row) => row.run.state !== "idle"),
    finished: !running && rows.some((row) => row.run.state === "done" || row.run.state === "error"),
    title:
      actionable.length > 0
        ? `Update ${plural(actionable.length, "machine")}?`
        : visibleRows.length > 0
          ? "Updates available"
          : "Everything is up to date",
    summary: [latestArgos ? `Argos v${latestArgos}` : null, agentCount > 0 ? plural(agentCount, "agent update") : null]
      .filter(Boolean)
      .join(" · "),
  };
}

function UpdateDialogFooter({
  checking,
  running,
  finished,
  canUpdate,
  onCheckAgain,
  onClose,
  onUpdate,
}: {
  checking: boolean;
  running: boolean;
  finished: boolean;
  canUpdate: boolean;
  onCheckAgain: () => void;
  onClose: () => void;
  onUpdate: () => void;
}) {
  return (
    <DialogFooter className="items-center border-t bg-muted/40 px-5 py-3 sm:justify-between">
      <Button variant="ghost" size="sm" disabled={checking || running} onClick={onCheckAgain}>
        <Icon
          icon={checking ? "lucide:loader-2" : "lucide:refresh-cw"}
          className={`h-3.5 w-3.5${checking ? " animate-spin" : ""}`}
        />
        Check again
      </Button>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={running} onClick={onClose}>
          {finished ? "Close" : "Cancel"}
        </Button>
        {!finished && (
          <Button
            size="sm"
            data-testid="update-dialog-confirm"
            disabled={running || checking || !canUpdate}
            onClick={onUpdate}
          >
            {running && <Icon icon="lucide:loader-2" className="h-3.5 w-3.5 animate-spin" />}
            {running ? "Updating…" : "Update"}
          </Button>
        )}
      </div>
    </DialogFooter>
  );
}

function MachineRowsTable({ rows, showStatus }: { rows: Array<MachineUpdateRow>; showStatus: boolean }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Machine</TableHead>
          <TableHead>Argos</TableHead>
          <TableHead>Agents</TableHead>
          {showStatus && <TableHead>Status</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.machineId} className="align-top">
            <TableCell className="font-medium">
              {row.name}
              {row.isSelf && <span className="block text-[11px] text-muted-foreground">This app</span>}
            </TableCell>
            <TableCell>
              <ArgosCell row={row} />
            </TableCell>
            <TableCell>
              <AgentsCell row={row} />
            </TableCell>
            {showStatus && (
              <TableCell className="max-w-48 whitespace-normal">
                <StatusCell row={row} />
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export default function UpdateDialog({ open, onOpenChange }: UpdateDialogProps) {
  const { rows, checking, running } = useUpdateCenter();

  useEffect(() => {
    if (!open) {
      return;
    }
    resetRunStates();
    void refreshUpdates();
  }, [open]);

  const model = deriveDialogModel(rows, running);

  let description: ReactNode = "No updates found.";
  if (checking && model.visibleRows.length === 0) {
    description = "Checking machines…";
  } else if (model.summary) {
    description = model.summary;
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !running && onOpenChange(next)}>
      <DialogContent className="gap-0 p-0 sm:max-w-xl" showCloseButton={!running}>
        <DialogHeader className="px-5 pb-3 pt-5">
          <DialogTitle>{model.title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        {model.visibleRows.length > 0 && (
          <div className="max-h-[50vh] overflow-y-auto px-5 pb-3">
            <MachineRowsTable rows={model.visibleRows} showStatus={model.showStatus} />
          </div>
        )}

        {model.offline.length > 0 && (
          <p className="px-5 pb-3 text-xs text-muted-foreground">
            Couldn&apos;t reach {model.offline.map((row) => row.name).join(", ")}.
          </p>
        )}

        <UpdateDialogFooter
          checking={checking}
          running={running}
          finished={model.finished}
          canUpdate={model.canUpdate}
          onCheckAgain={() => {
            resetRunStates();
            void refreshUpdates({ force: true });
          }}
          onClose={() => onOpenChange(false)}
          onUpdate={() => void runAllUpdates()}
        />
      </DialogContent>
    </Dialog>
  );
}
