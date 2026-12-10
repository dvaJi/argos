import { cn } from "#shadcn/lib/utils";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Icon } from "@iconify/react";
import { Button } from "#shadcn/components/ui/button";
import { Badge } from "#shadcn/components/ui/badge";
import { Input } from "#shadcn/components/ui/input";
import { Skeleton } from "#shadcn/components/ui/skeleton";
import { toast } from "#/components/use-toast";
import { createToolchainClient } from "#api/ToolchainClient";
import type {
  InstallableToolchain,
  ToolchainName,
  ToolchainSource,
  ToolchainStatus,
} from "@argos/shared-contracts/routes";

const toolchainClient = createToolchainClient();

const TOOL_DESCRIPTIONS: Record<ToolchainName, { title: string; description: string }> = {
  node: {
    title: "Node.js",
    description:
      "Runs npx-based ACP agents and Node MCP servers. Managed installs are pinned, SHA-256 verified, and isolated from your system.",
  },
  uv: {
    title: "uv",
    description:
      "Runs uvx-based MCP servers and Python tooling. Ships as a bundled seed; a managed install overrides it with the pinned release.",
  },
  python: {
    title: "Python",
    description:
      "Runs python-based MCP servers, skills and agent scripts. The managed copy is installed through uv from a verified python-build-standalone build. The Microsoft Store python stub is ignored.",
  },
  bun: {
    title: "Bun",
    description:
      "Runs bunx-based MCP servers and Bun scripts. The managed copy is pinned, SHA-256 verified, and adds bunx.",
  },
  git: {
    title: "Git",
    description:
      "Used by agents and by Argos itself for diffs, worktrees and project import. On Windows, Argos can install a verified MinGit; elsewhere use your system git.",
  },
  ripgrep: {
    title: "ripgrep",
    description: "Fast file search used by agent tools. Resolved from the bundled seed or your system install.",
  },
};

const MANAGEABLE: Array<ToolchainName> = ["node", "uv", "python", "bun", "git", "ripgrep"];

/** Older daemons don't report `installable`; they could only install Node and uv. */
function isInstallable(status: ToolchainStatus): status is ToolchainStatus & { tool: InstallableToolchain } {
  return status.installable ?? (status.tool === "node" || status.tool === "uv");
}

function SourceBadge({ source }: { source: ToolchainSource }) {
  const label = source.charAt(0).toUpperCase() + source.slice(1);
  return (
    <Badge
      variant="outline"
      className={cn(
        source === "managed"
          ? "bg-green-600/15 text-green-700 dark:text-green-400 border-green-600/30"
          : source === "bundled"
            ? "bg-blue-600/15 text-blue-700 dark:text-blue-400 border-blue-600/30"
            : source === "system"
              ? "bg-violet-600/15 text-violet-700 dark:text-violet-400 border-violet-600/30"
              : source === "custom"
                ? "bg-amber-600/15 text-amber-700 dark:text-amber-400 border-amber-600/30"
                : "bg-muted text-muted-foreground border-border",
        "text-xs font-medium",
      )}
    >
      {label}
    </Badge>
  );
}

function ToolchainCard({
  status,
  busy,
  blockedReason,
  onInstall,
  onCancel,
  onRevert,
  onSetCustom,
}: {
  status: ToolchainStatus;
  busy: boolean;
  /** Why a managed install can't start right now (e.g. Python needs uv). */
  blockedReason?: string;
  onInstall: (tool: InstallableToolchain) => void;
  onCancel: (tool: InstallableToolchain) => void;
  onRevert: (tool: ToolchainName) => void;
  onSetCustom: (tool: ToolchainName, path: string) => void;
}) {
  const [customPath, setCustomPath] = useState("");
  const [showCustomInput, setShowCustomInput] = useState(false);
  const meta = TOOL_DESCRIPTIONS[status.tool];
  const installable = isInstallable(status);
  const installing = status.install != null && status.install.phase !== "idle";

  return (
    <div className="flex flex-col gap-3 rounded-2xl border bg-background p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold">{meta.title}</span>
          <SourceBadge source={status.source} />
          {status.path && status.source !== "unconfigured" ? (
            <span className="flex items-center gap-1 text-xs text-green-700 dark:text-green-400">
              <Icon icon="lucide:circle-check" className="size-3.5" />
              Ready
            </span>
          ) : null}
          {status.version ? <span className="font-mono text-xs text-muted-foreground">{status.version}</span> : null}
          {status.pin ? <span className="text-xs text-muted-foreground">pin {status.pin}</span> : null}
        </div>
        <div className="flex items-center gap-2">
          {installable ? (
            installing ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => onCancel(status.tool as InstallableToolchain)}
              >
                <Icon icon="lucide:x" className="mr-1 size-3.5" /> Cancel
              </Button>
            ) : (
              <Button
                size="sm"
                // A tool already resolved from the system / bundled seed / a custom
                // path works as-is; installing then only adds an optional pinned,
                // verified managed copy that takes precedence — not a fix.
                variant={status.source !== "managed" && status.path ? "ghost" : "outline"}
                disabled={busy || Boolean(blockedReason)}
                title={
                  blockedReason
                    ? blockedReason
                    : status.source === "managed"
                      ? "Re-download and verify the managed install"
                      : status.path
                        ? `Already available (${status.source}). Installs a pinned, SHA-256 verified copy managed by Argos that will be used instead.`
                        : "Download a pinned, SHA-256 verified copy managed by Argos"
                }
                onClick={() => onInstall(status.tool as InstallableToolchain)}
              >
                <Icon icon="lucide:download" className="mr-1 size-3.5" />
                {status.source === "managed" ? "Repair" : status.path ? "Install managed copy" : "Install"}
              </Button>
            )
          ) : null}
          {status.explicit || status.source === "managed" ? (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRevert(status.tool)}>
              Revert
            </Button>
          ) : null}
        </div>
      </div>

      <p className="text-pretty text-xs leading-5 text-muted-foreground">{meta.description}</p>

      {installing ? (
        <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          <Icon icon="lucide:loader-circle" className="size-3.5 animate-spin" />
          {status.install?.phase === "downloading" ? "Downloading…" : null}
          {status.install?.phase === "extracting" ? "Extracting…" : null}
          {status.install?.phase === "activating" ? "Activating…" : null}
          {status.install?.phase === "idle" ? "Finishing…" : null}
        </div>
      ) : null}

      {status.error ? (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <Icon icon="lucide:alert-triangle" className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{status.error}</span>
        </div>
      ) : null}

      <div className="min-w-0 break-all font-mono text-xs text-muted-foreground">
        {status.path ?? "Not found. Commands that need it fall back to a PATH lookup."}
      </div>

      {showCustomInput ? (
        <div className="flex items-center gap-2">
          <Input
            value={customPath}
            onChange={(event) => setCustomPath(event.target.value)}
            placeholder="Path to the executable…"
            className="h-8 font-mono text-xs"
          />
          <Button
            size="sm"
            disabled={busy || customPath.trim().length === 0}
            onClick={() => {
              onSetCustom(status.tool, customPath.trim());
              setShowCustomInput(false);
              setCustomPath("");
            }}
          >
            Save
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setShowCustomInput(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <button
          type="button"
          className="w-fit text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          onClick={() => setShowCustomInput(true)}
        >
          Use a custom executable…
        </button>
      )}
    </div>
  );
}

export default function ToolchainsSettings() {
  const [tools, setTools] = useState<Array<ToolchainStatus> | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pollRef = useRef<number | null>(null);

  const refresh = async () => {
    try {
      const result = await toolchainClient.list();
      setTools(result.tools);
      setLoadError(null);
      return result.tools;
    } catch (error) {
      // Fail visible: keep the previous snapshot (if any) on screen and show
      // an explicit retry path instead of skeletons forever.
      setLoadError(error instanceof Error ? error.message : String(error));
      setTools((current) => current ?? []);
      return [];
    }
  };

  const refreshEvent = useEffectEvent(() => void refresh());

  useEffect(() => {
    queueMicrotask(() => refreshEvent());
  }, []);

  // Poll while any install is in flight so progress phases stay live.
  const installing = tools?.some((tool) => tool.install != null && tool.install.phase !== "idle");
  const pollTick = useEffectEvent(() => void refresh());
  useEffect(() => {
    if (installing && pollRef.current == null) {
      pollRef.current = window.setInterval(() => pollTick(), 1500);
    } else if (!installing && pollRef.current != null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
    return () => {
      if (pollRef.current != null) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [installing]);

  const run = async (action: () => Promise<unknown>, successTitle: string) => {
    setBusy(true);
    try {
      await action();
      await refresh();
      toast({ title: successTitle });
    } catch (error) {
      toast({
        title: "Action failed",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    }
    setBusy(false);
  };

  return (
    <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-lg font-semibold tracking-tight">Toolchains</h1>
        <p className="text-sm text-muted-foreground">
          External runtimes used by ACP agents, MCP servers, and agent tools. Managed installs are pinned and SHA-256
          verified; nothing here mutates your system installation.
        </p>
      </div>

      {tools == null && !loadError ? (
        <div className="flex flex-col gap-3">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-32 rounded-2xl" />
          ))}
        </div>
      ) : loadError && !tools?.length ? (
        <div className="flex max-w-3xl flex-col items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/10 p-4">
          <span className="text-sm text-destructive">Could not load toolchains: {loadError}</span>
          <Button size="sm" variant="outline" onClick={() => void refresh()}>
            Retry
          </Button>
        </div>
      ) : tools ? (
        <div className="grid max-w-3xl gap-3">
          {MANAGEABLE.map((tool) => {
            const status = tools.find((entry) => entry.tool === tool);
            if (!status) {
              return null;
            }
            return (
              <ToolchainCard
                key={tool}
                status={status}
                busy={busy}
                blockedReason={
                  tool === "python" && !tools.find((entry) => entry.tool === "uv")?.path
                    ? "Python is installed through uv. Install or configure uv first."
                    : undefined
                }
                onInstall={(name) => void run(() => toolchainClient.install(name), `Installing ${name}…`)}
                onCancel={(name) => void run(() => toolchainClient.cancelInstall(name), "Cancellation requested")}
                onRevert={(name) => void run(() => toolchainClient.removeSource(name), "Reverted")}
                onSetCustom={(name, path) =>
                  void run(() => toolchainClient.setSource({ tool: name, source: "custom", path }), "Custom path saved")
                }
              />
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
