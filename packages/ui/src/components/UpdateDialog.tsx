import { useEffect } from "react";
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
  type MachineUpdateRow,
  refreshUpdates,
  resetRunStates,
  rowHasUpdates,
  rowIsActionable,
  runAllUpdates,
  useUpdateCenter,
} from "#/stores/updateCenter";

interface UpdateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function ArgosCell({ row }: { row: MachineUpdateRow }) {
  const argos = row.argos;
  if (!argos?.hasUpdate) return <span className="text-muted-foreground">Up to date</span>;

  const versions = (
    <span className="font-mono text-xs">
      {argos.currentVersion ? `v${argos.currentVersion} → ` : ""}v{argos.latestVersion}
    </span>
  );
  let note: React.ReactNode = null;
  if (argos.kind === "app") {
    note =
      argos.phase === "downloading"
        ? `Downloading${argos.progressPercent !== null ? ` ${argos.progressPercent}%` : "…"}`
        : argos.phase === "ready"
          ? "Downloaded · restarts last"
          : "This app · restarts last";
  } else if (argos.legacy) {
    note = (
      <>
        Run <code className="font-mono">argos-daemon update</code> on it once
      </>
    );
  } else if (!argos.canSelfUpdate) {
    note = argos.releaseUrl ? (
      <a href={argos.releaseUrl} target="_blank" rel="noreferrer" className="text-primary hover:underline">
        Update manually
      </a>
    ) : (
      "Update manually"
    );
  } else if (!argos.supervised) {
    note = "Needs a manual restart";
  }

  return (
    <div className="flex flex-col">
      {versions}
      {note && <span className="text-[11px] text-muted-foreground">{note}</span>}
    </div>
  );
}

function AgentsCell({ row }: { row: MachineUpdateRow }) {
  if (row.agents.length === 0) return <span className="text-muted-foreground">—</span>;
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
  if (run.state === "idle") return null;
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

export default function UpdateDialog({ open, onOpenChange }: UpdateDialogProps) {
  const { rows, checking, running } = useUpdateCenter();

  useEffect(() => {
    if (!open) return;
    resetRunStates();
    void refreshUpdates();
  }, [open]);

  const visibleRows = rows.filter((row) => rowHasUpdates(row) || row.run.state !== "idle");
  const actionableRows = rows.filter(rowIsActionable);
  const offline = rows.filter((row) => !row.online);
  const agentCount = visibleRows.reduce((sum, row) => sum + row.agents.length, 0);
  const latestArgos = visibleRows.find((row) => row.argos?.hasUpdate)?.argos?.latestVersion ?? null;
  const finished = !running && rows.some((row) => row.run.state === "done" || row.run.state === "error");
  const showStatus = rows.some((row) => row.run.state !== "idle");

  const title =
    actionableRows.length > 0
      ? `Update ${plural(actionableRows.length, "machine")}?`
      : visibleRows.length > 0
        ? "Updates available"
        : "Everything is up to date";
  const summary = [
    latestArgos ? `Argos v${latestArgos}` : null,
    agentCount > 0 ? plural(agentCount, "agent update") : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Dialog open={open} onOpenChange={(next) => !running && onOpenChange(next)}>
      <DialogContent className="gap-0 p-0 sm:max-w-xl" showCloseButton={!running}>
        <DialogHeader className="px-5 pb-3 pt-5">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {checking && visibleRows.length === 0 ? "Checking machines…" : summary || "No updates found."}
          </DialogDescription>
        </DialogHeader>

        {visibleRows.length > 0 && (
          <div className="max-h-[50vh] overflow-y-auto px-5 pb-3">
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
                {visibleRows.map((row) => (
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
          </div>
        )}

        {offline.length > 0 && (
          <p className="px-5 pb-3 text-xs text-muted-foreground">
            Couldn&apos;t reach {offline.map((row) => row.name).join(", ")}.
          </p>
        )}

        <DialogFooter className="items-center border-t bg-muted/40 px-5 py-3 sm:justify-between">
          <Button
            variant="ghost"
            size="sm"
            disabled={checking || running}
            onClick={() => {
              resetRunStates();
              void refreshUpdates({ force: true });
            }}
          >
            <Icon
              icon={checking ? "lucide:loader-2" : "lucide:refresh-cw"}
              className={`h-3.5 w-3.5${checking ? " animate-spin" : ""}`}
            />
            Check again
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={running} onClick={() => onOpenChange(false)}>
              {finished ? "Close" : "Cancel"}
            </Button>
            {!finished && (
              <Button
                size="sm"
                data-testid="update-dialog-confirm"
                disabled={running || checking || actionableRows.length === 0}
                onClick={() => void runAllUpdates()}
              >
                {running && <Icon icon="lucide:loader-2" className="h-3.5 w-3.5 animate-spin" />}
                {running ? "Updating…" : "Update"}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
