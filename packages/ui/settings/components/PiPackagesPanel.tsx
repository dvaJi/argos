import { useEffect, useState } from "react";
import { Icon } from "@iconify/react";
import { Button } from "#shadcn/components/ui/button";
import { Input } from "#shadcn/components/ui/input";
import { Badge } from "#shadcn/components/ui/badge";
import { Switch } from "#shadcn/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "#shadcn/components/ui/dialog";
import { ScrollArea } from "#shadcn/components/ui/scroll-area";
import { createPiPackageClient } from "#api/PiPackageClient";

type PackageEntry = string | { source: string };
type SearchResult = Awaited<ReturnType<ReturnType<typeof createPiPackageClient>["search"]>>[number];
type UpdateInfo = Awaited<ReturnType<ReturnType<typeof createPiPackageClient>["checkUpdates"]>>[number];
type ChangelogResult = Awaited<ReturnType<ReturnType<typeof createPiPackageClient>["changelog"]>>;

const sourceOf = (entry: PackageEntry) => (typeof entry === "string" ? entry : entry.source);
const piPackageClient = createPiPackageClient();

interface ChangelogDialogState {
  name: string;
  loading: boolean;
  content: string;
  url: string;
  truncated: boolean;
  error: string;
}

export default function PiPackagesPanel({ agentId, projectDir }: { agentId: string; projectDir?: string }) {
  const [installed, setInstalled] = useState<Array<PackageEntry>>([]);
  const [results, setResults] = useState<Array<SearchResult>>([]);
  const [updates, setUpdates] = useState<Record<string, UpdateInfo>>({});
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [trusted, setTrusted] = useState(false);
  const [changelog, setChangelog] = useState<ChangelogDialogState | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([
      piPackageClient.list(agentId),
      projectDir ? piPackageClient.getProjectTrust(agentId, projectDir) : Promise.resolve(false),
    ])
      .then(([packages, projectTrusted]) => {
        if (!active) {
          return;
        }
        setInstalled(packages);
        setTrusted(projectTrusted);
        setUpdates({});
      })
      .catch((error_) => active && setError(error_ instanceof Error ? error_.message : String(error_)));
    return () => {
      active = false;
    };
  }, [agentId, projectDir]);

  const installedSources = new Set(installed.map(sourceOf));
  const updateCount = Object.values(updates).filter((item) => item.updateAvailable).length;

  const search = () => {
    setBusy(true);
    setError("");
    void piPackageClient
      .search(query)
      .then(setResults)
      .catch((error_) => setError(error_ instanceof Error ? error_.message : String(error_)))
      .finally(() => setBusy(false));
  };

  const install = (source: string) => {
    setBusy(true);
    void piPackageClient
      .install(agentId, source)
      .then(setInstalled)
      .catch((error_) => setError(error_ instanceof Error ? error_.message : String(error_)))
      .finally(() => setBusy(false));
  };

  const remove = (source: string) => {
    setBusy(true);
    void piPackageClient
      .remove(agentId, source)
      .then((packages) => {
        setInstalled(packages);
        setUpdates((current) => {
          const next = { ...current };
          delete next[source];
          return next;
        });
      })
      .catch((error_) => setError(error_ instanceof Error ? error_.message : String(error_)))
      .finally(() => setBusy(false));
  };

  const checkUpdates = () => {
    setChecking(true);
    setError("");
    void piPackageClient
      .checkUpdates(agentId)
      .then((items) => {
        setUpdates(Object.fromEntries(items.map((item) => [item.source, item])));
        setResults([]);
      })
      .catch((error_) => setError(error_ instanceof Error ? error_.message : String(error_)))
      .finally(() => setChecking(false));
  };

  const update = (source: string) => {
    setBusy(true);
    setError("");
    void piPackageClient
      .update(agentId, source)
      .then((packages) => {
        setInstalled(packages);
        setUpdates((current) => {
          const next = { ...current };
          delete next[source];
          return next;
        });
      })
      .catch((error_) => setError(error_ instanceof Error ? error_.message : String(error_)))
      .finally(() => setBusy(false));
  };

  const openChangelog = (name: string) => {
    setChangelog({ name, loading: true, content: "", url: "", truncated: false, error: "" });
    void piPackageClient
      .changelog(name)
      .then((result: ChangelogResult) => {
        setChangelog((current) =>
          current?.name === name
            ? {
                name,
                loading: false,
                content: result.changelog,
                url: result.url,
                truncated: result.truncated,
                error: "",
              }
            : current,
        );
      })
      .catch((error_) => {
        setChangelog((current) =>
          current?.name === name
            ? {
                name,
                loading: false,
                content: "",
                url: "",
                truncated: false,
                error: error_ instanceof Error ? error_.message : String(error_),
              }
            : current,
        );
      });
  };

  const updateBadge = (source: string): UpdateInfo | undefined => {
    const info = updates[source];
    return info?.updateAvailable ? info : undefined;
  };

  return (
    <section className="space-y-4 rounded-2xl border border-border p-5">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold">
            Pi packages
            <Badge variant="outline">{installed.length} installed</Badge>
            {updateCount ? (
              <Badge variant="secondary">
                {updateCount} update{updateCount > 1 ? "s" : ""}
              </Badge>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            Packages can add Pi extensions, tools, skills, prompts, themes, and providers to this agent. Install only
            packages you trust: their code runs in the agent worker with access to the agent workspace.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Button
            variant="outline"
            size="sm"
            disabled={checking || !installed.length}
            onClick={() => void checkUpdates()}
          >
            <Icon icon="lucide:refresh-cw" className={`mr-2 h-4 w-4 ${checking ? "animate-spin" : ""}`} />
            {checking ? "Checking…" : "Check updates"}
          </Button>
          {projectDir ? (
            <label className="flex items-center gap-2 text-xs">
              Trust project resources
              <Switch
                checked={trusted}
                disabled={busy}
                onCheckedChange={(value) => {
                  setBusy(true);
                  void piPackageClient
                    .setProjectTrust(agentId, projectDir, value)
                    .then(setTrusted)
                    .catch((error_) => setError(error_ instanceof Error ? error_.message : String(error_)))
                    .finally(() => setBusy(false));
                }}
              />
            </label>
          ) : null}
        </div>
      </div>

      <div className="flex gap-2">
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && void search()}
          placeholder="Search npm packages tagged pi-package"
        />
        <Button variant="outline" disabled={busy} onClick={() => void search()}>
          <Icon icon="lucide:search" className="mr-2 h-4 w-4" />
          Search
        </Button>
      </div>

      {error ? <div className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</div> : null}

      {installed.length ? (
        <div className="space-y-2">
          {installed.map((entry) => {
            const source = sourceOf(entry);
            const pending = updateBadge(source);
            const info = updates[source];
            const infoLabel = !info
              ? null
              : !info.supported
                ? "non-npm source"
                : !info.latestVersion
                  ? "check failed"
                  : pending
                    ? `v${info.installedSpec || "?"} → v${info.latestVersion}`
                    : `v${info.latestVersion} up to date`;
            return (
              <div
                key={source}
                className="flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <code className="truncate text-xs">{source}</code>
                  {infoLabel ? (
                    <Badge variant={pending ? "secondary" : "outline"} className="shrink-0 font-normal">
                      {infoLabel}
                    </Badge>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy || !info?.supported}
                    onClick={() => openChangelog(info?.name || source)}
                  >
                    <Icon icon="lucide:history" className="mr-2 h-4 w-4" />
                    Changelog
                  </Button>
                  {pending ? (
                    <Button size="sm" disabled={busy} onClick={() => void update(source)}>
                      {busy ? "Updating…" : `Update to v${info?.latestVersion}`}
                    </Button>
                  ) : null}
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => void remove(source)}>
                    Remove
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {results.length ? (
        <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
          {results.map((item) => (
            <div key={item.name} className="flex items-start justify-between gap-3 rounded-xl border border-border p-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium">
                  {item.name}
                  <span className="text-[10px] text-muted-foreground">{item.version}</span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{item.description || "No description"}</p>
              </div>
              <Button
                size="sm"
                disabled={busy || installedSources.has(item.name)}
                onClick={() => void install(item.name)}
              >
                {installedSources.has(item.name) ? "Installed" : "Install"}
              </Button>
            </div>
          ))}
        </div>
      ) : null}

      <Dialog
        open={changelog !== null}
        onOpenChange={(open) => {
          if (!open) {
            setChangelog(null);
          }
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Changelog — {changelog?.name}</DialogTitle>
            <DialogDescription>
              {changelog?.url ? (
                <a
                  href={changelog.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-muted-foreground underline underline-offset-2"
                >
                  {changelog.url}
                </a>
              ) : null}
            </DialogDescription>
          </DialogHeader>
          {changelog?.loading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Icon icon="lucide:loader-circle" className="h-4 w-4 animate-spin" />
              Loading changelog…
            </div>
          ) : changelog?.error ? (
            <div className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{changelog.error}</div>
          ) : (
            <ScrollArea className="max-h-[60vh] rounded-lg border border-border">
              <pre className="whitespace-pre-wrap p-4 font-mono text-xs leading-relaxed">{changelog?.content}</pre>
            </ScrollArea>
          )}
          {changelog?.truncated ? (
            <p className="text-[10px] text-muted-foreground">Changelog truncated at 48,000 characters.</p>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}
