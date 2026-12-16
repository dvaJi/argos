import { useEffect, useState } from "react";
import { Icon } from "@iconify/react";
import { Button } from "#shadcn/components/ui/button";
import { Input } from "#shadcn/components/ui/input";
import { Label } from "#shadcn/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "#shadcn/components/ui/select";
import { Switch } from "#shadcn/components/ui/switch";
import { useToast } from "#/components/use-toast";
import AgentCombobox from "#/components/AgentCombobox";
import FieldHelpPopover from "#/components/FieldHelpPopover";
import SessionPickerDialog from "#/components/SessionPickerDialog";
import RunLimitSelect, { DEFAULT_RUN_LIMIT } from "#/components/triggers/RunLimitSelect";
import { TRIGGER_TYPE_ICONS } from "#/components/triggers/triggerTypeIcons";
import { createConfigClient } from "#api/ConfigClient";
import { createDeviceClient } from "#api/DeviceClient";
import { createSettingsClient } from "#api/SettingsClient";
import { createTriggersClient } from "#api/TriggersClient";
import type { Agent, SessionWithState } from "@argos/shared/types/agent-interface";
import { TRIGGER_TYPES, TRIGGER_TYPE_INFO } from "@argos/shared/triggers";
import type { TriggerRecord, TriggerType, TriggerUpsertInput } from "@argos/shared/triggers";
import SettingsPageShell from "./control-center/SettingsPageShell";
import PromptTemplatePicker from "./prompt/PromptTemplatePicker";

const triggersClient = createTriggersClient();
const configClient = createConfigClient();
const deviceClient = createDeviceClient();
const settingsClient = createSettingsClient();

function emptyDraft(type: TriggerType): TriggerUpsertInput {
  const base: TriggerUpsertInput = {
    name: TRIGGER_TYPE_INFO[type].label,
    type,
    config: {},
    prompt: "",
    agentId: "argos",
    sessionId: null,
    maxConcurrent: DEFAULT_RUN_LIMIT,
    trust: type === "command" ? "owner" : "outside",
    enabled: true,
    when: {},
  };
  if (type === "folder") {
    return { ...base, config: { path: "" } };
  }
  if (type === "http") {
    return { ...base, config: { every: "5m", method: "GET" } };
  }
  if (type === "command") {
    return { ...base, config: { every: "1m", timeout: "30s", follow: false } };
  }
  if (type === "stream") {
    // No kind: the daemon picks WebSocket for ws:// and wss://, SSE otherwise.
    return { ...base, config: {} };
  }
  return base;
}

function summarize(trigger: TriggerRecord): string {
  const config = trigger.config;
  if (trigger.type === "folder") {
    return `${config.path ?? "No folder"}${config.pattern ? ` · ${config.pattern}` : ""}`;
  }
  if (trigger.type === "http") {
    return `${config.method ?? "GET"} ${config.url ?? "No URL"} · every ${config.every ?? "5m"}`;
  }
  if (trigger.type === "command") {
    return `${config.command ?? "No command"} · ${config.follow ? "follow" : `every ${config.every ?? "1m"}`}`;
  }
  if (trigger.type === "stream") {
    const kind = config.kind ?? (/^wss?:\/\//.test(config.url ?? "") ? "websocket" : "sse");
    return `${kind} ${config.url ?? "No URL"}`;
  }
  return trigger.webhookUrl ?? trigger.webhookPath ?? "Webhook";
}

export default function TriggersSettings() {
  const { toast } = useToast();
  const [triggers, setTriggers] = useState<Array<TriggerRecord>>([]);
  const [agents, setAgents] = useState<Array<Agent>>([]);
  const [draft, setDraft] = useState<TriggerUpsertInput>(() => emptyDraft("webhook"));
  const [whenText, setWhenText] = useState("{}");
  const [headersText, setHeadersText] = useState("{}");
  const [filter, setFilter] = useState<TriggerType | "all">("all");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [sessionDialogOpen, setSessionDialogOpen] = useState(false);
  const [selectedSession, setSelectedSession] = useState<SessionWithState | null>(null);
  const agentOptions =
    agents.length > 0 ? agents : [{ id: "argos", name: "Argos", type: "argos" as const, enabled: true } as Agent];
  // Argos cannot hold an external agent to read-only tools, so the daemon refuses these runs.
  const acpOutside =
    (draft.trust ?? "outside") === "outside" &&
    agentOptions.find((agent) => agent.id === draft.agentId)?.type === "acp";
  const visible = filter === "all" ? triggers : triggers.filter((trigger) => trigger.type === filter);

  const load = async () => {
    setLoading(true);
    try {
      const [nextTriggers, nextAgents] = await Promise.all([triggersClient.list(), configClient.listAgents()]);
      setTriggers(nextTriggers);
      setAgents(nextAgents.filter((agent) => agent.enabled));
    } catch (error) {
      toast({
        title: "Could not load triggers",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    }
    setLoading(false);
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [nextTriggers, nextAgents] = await Promise.all([triggersClient.list(), configClient.listAgents()]);
        if (!cancelled) {
          setTriggers(nextTriggers);
          setAgents(nextAgents.filter((agent) => agent.enabled));
        }
      } catch (error) {
        if (!cancelled) {
          toast({
            title: "Could not load triggers",
            description: error instanceof Error ? error.message : String(error),
            variant: "destructive",
          });
        }
      }
      if (!cancelled) {
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [toast]);

  const save = async () => {
    setSaving(true);
    try {
      const when = parseWhen(whenText);
      const headers = parseHeaders(headersText);
      await triggersClient.upsert({
        ...draft,
        // The branch field is disabled without a folder, so a leftover value must not block saving.
        worktreeBase: draft.projectDir?.trim() ? draft.worktreeBase : null,
        when,
        config: { ...draft.config, headers },
      });
      setDraft(emptyDraft(draft.type));
      setWhenText("{}");
      setHeadersText("{}");
      setSelectedSession(null);
      await load();
      toast({ title: "Trigger saved" });
    } catch (error) {
      toast({
        title: "Could not save trigger",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    }
    setSaving(false);
  };

  const setConfig = (patch: Partial<TriggerUpsertInput["config"]>) => {
    setDraft((prev) => ({ ...prev, config: { ...prev.config, ...patch } }));
  };

  const browseFolder = async (onSelect: (path: string) => void) => {
    try {
      const result = await deviceClient.selectDirectory();
      if (!result.canceled && result.filePaths[0]) {
        onSelect(result.filePaths[0]);
      }
    } catch (error) {
      toast({
        title: "Could not open the folder picker",
        description:
          error instanceof Error ? error.message : "Folder browsing is only available in the Argos desktop app.",
        variant: "destructive",
      });
    }
  };

  const remove = async (id: string) => {
    await triggersClient.remove(id);
    await load();
  };

  const toggle = async (trigger: TriggerRecord, enabled: boolean) => {
    await triggersClient.toggle(trigger.id, enabled);
    await load();
  };

  const setLimit = async (trigger: TriggerRecord, maxConcurrent: number | null) => {
    const { id, name, type, config, prompt, agentId, sessionId, trust, enabled } = trigger;
    try {
      // Fields left out (folder, worktree, filter) keep their stored value.
      await triggersClient.upsert({
        id,
        name,
        type,
        config,
        prompt,
        agentId,
        sessionId,
        trust,
        enabled,
        maxConcurrent,
      });
      await load();
    } catch (error) {
      toast({
        title: "Could not change the limit",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    }
  };

  const changeType = (type: TriggerType) => {
    setDraft(emptyDraft(type));
    setSelectedSession(null);
    setWhenText("{}");
    setHeadersText("{}");
  };

  const edit = (trigger: TriggerRecord) => {
    const {
      id,
      name,
      type,
      config,
      prompt,
      agentId,
      sessionId,
      projectDir,
      worktreeBase,
      maxConcurrent,
      trust,
      enabled,
      when,
    } = trigger;
    setDraft({
      id,
      name,
      type,
      config,
      prompt,
      agentId,
      sessionId,
      projectDir,
      worktreeBase,
      maxConcurrent,
      trust,
      enabled,
      when,
    });
    setSelectedSession(null);
    setWhenText(JSON.stringify(when ?? {}, null, 2));
    setHeadersText(
      config.headers && Object.keys(config.headers).length > 0 ? JSON.stringify(config.headers, null, 2) : "{}",
    );
  };

  const cancelEdit = () => {
    setDraft(emptyDraft("webhook"));
    setSelectedSession(null);
    setWhenText("{}");
    setHeadersText("{}");
  };

  return (
    <SettingsPageShell
      data-testid="settings-triggers-page"
      title="Triggers"
      eyebrow="Tools"
      description="Start an agent from a webhook, folder, HTTP poll, command, or event stream"
    >
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button variant={filter === "all" ? "secondary" : "ghost"} size="sm" onClick={() => setFilter("all")}>
          All
        </Button>
        {TRIGGER_TYPES.map((type) => (
          <Button
            key={type}
            variant={filter === type ? "secondary" : "ghost"}
            size="sm"
            onClick={() => setFilter(type)}
          >
            <Icon icon={TRIGGER_TYPE_ICONS[type]} className="mr-1 size-3.5" />
            {TRIGGER_TYPE_INFO[type].label}
          </Button>
        ))}
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          onClick={() => void settingsClient.openSettings({ routeName: "settings-scheduled-tasks" })}
        >
          <Icon icon="lucide:calendar-clock" className="mr-1 size-3.5" />
          Scheduled tasks
        </Button>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
        <section className="space-y-3 rounded-lg border bg-card/40 p-4">
          <div className="text-sm font-medium">Your triggers</div>
          {loading ? (
            <div className="text-sm text-muted-foreground">Loading…</div>
          ) : visible.length === 0 ? (
            <div className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
              No triggers yet. Pick a type on the right and save one.
            </div>
          ) : (
            <div className="space-y-2">
              {visible.map((trigger) => (
                <div key={trigger.id} className="rounded-md border bg-background/60 p-3">
                  <div className="flex items-center gap-2">
                    <Icon icon={TRIGGER_TYPE_ICONS[trigger.type]} className="h-4 w-4 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{trigger.name}</span>
                    <Switch checked={trigger.enabled} onCheckedChange={(value) => void toggle(trigger, value)} />
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      aria-label="Edit trigger"
                      onClick={() => edit(trigger)}
                    >
                      <Icon icon="lucide:pencil" className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      aria-label="Delete trigger"
                      onClick={() => void remove(trigger.id)}
                    >
                      <Icon icon="lucide:trash-2" className="h-3.5 w-3.5 text-destructive" />
                    </Button>
                  </div>
                  <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                    <div>
                      {TRIGGER_TYPE_INFO[trigger.type].label} · {summarize(trigger)}
                    </div>
                    <div>
                      Agent: <span className="text-foreground">{trigger.agentId}</span>
                      {trigger.sessionId ? ` · session ${trigger.sessionId.slice(0, 8)}` : " · new session"}
                    </div>
                    {trigger.projectDir && (
                      <div className="truncate">
                        Project: {trigger.projectDir}
                        {trigger.worktreeBase && ` · new worktree from ${trigger.worktreeBase}`}
                      </div>
                    )}
                    <div>Trust: {trigger.trust === "outside" ? "outside content (read-only)" : "owner"}</div>
                    <div className="flex items-center gap-2">
                      Runs:
                      {trigger.sessionId ? (
                        "one at a time, in the same session"
                      ) : (
                        <RunLimitSelect
                          value={trigger.maxConcurrent}
                          className="h-6! px-2 text-xs"
                          onChange={(limit) => void setLimit(trigger, limit)}
                        />
                      )}
                    </div>
                    {trigger.type === "webhook" && trigger.webhookUrl && (
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="max-w-full truncate rounded bg-muted px-1 py-0.5">{trigger.webhookUrl}</code>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-[11px]"
                          onClick={() => void navigator.clipboard.writeText(trigger.webhookUrl!)}
                        >
                          Copy URL
                        </Button>
                        {trigger.secret && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => void navigator.clipboard.writeText(trigger.secret!)}
                          >
                            Copy secret
                          </Button>
                        )}
                      </div>
                    )}
                    {trigger.lastError && <div className="text-destructive">Last error: {trigger.lastError}</div>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-3 rounded-lg border bg-card/40 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-medium">{draft.id ? "Edit trigger" : "New trigger"}</div>
            {draft.id && (
              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={cancelEdit}>
                Cancel
              </Button>
            )}
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Type</Label>
            <Select
              value={draft.type}
              disabled={Boolean(draft.id)}
              onValueChange={(value) => changeType(value as TriggerType)}
            >
              <SelectTrigger className="h-8! w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TRIGGER_TYPES.map((type) => (
                  <SelectItem key={type} value={type}>
                    {TRIGGER_TYPE_INFO[type].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{TRIGGER_TYPE_INFO[draft.type].description}</p>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Name</Label>
            <Input
              className="h-8!"
              value={draft.name}
              onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
            />
          </div>

          {draft.type === "folder" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Folder path</Label>
                <div className="flex gap-1.5">
                  <Input
                    className="h-8! min-w-0 flex-1"
                    placeholder="/path/to/watch"
                    value={draft.config.path ?? ""}
                    onChange={(event) => setConfig({ path: event.target.value })}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 shrink-0"
                    onClick={() => void browseFolder((path) => setConfig({ path }))}
                  >
                    <Icon icon="lucide:folder-open" className="size-3.5" />
                  </Button>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">File pattern</Label>
                <Input
                  className="h-8!"
                  placeholder="*.pdf (optional)"
                  value={draft.config.pattern ?? ""}
                  onChange={(event) => setConfig({ pattern: event.target.value })}
                />
              </div>
            </div>
          )}

          {draft.type === "http" && (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">URL</Label>
                  <Input
                    className="h-8!"
                    placeholder="https://example.com/status.json"
                    value={draft.config.url ?? ""}
                    onChange={(event) => setConfig({ url: event.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Every</Label>
                  <Input
                    className="h-8!"
                    placeholder="5m"
                    value={draft.config.every ?? ""}
                    onChange={(event) => setConfig({ every: event.target.value })}
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Method</Label>
                  <Select
                    value={draft.config.method ?? "GET"}
                    onValueChange={(value) => setConfig({ method: value as "GET" | "POST" })}
                  >
                    <SelectTrigger className="h-8! w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="GET">GET</SelectItem>
                      <SelectItem value="POST">POST</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {draft.config.method === "POST" && (
                  <div className="space-y-1.5">
                    <Label htmlFor="trigger-http-body" className="text-xs text-muted-foreground">
                      Body
                    </Label>
                    <textarea
                      id="trigger-http-body"
                      className="min-h-16 w-full rounded-md border bg-background p-3 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      placeholder='{"key":"value"}'
                      value={draft.config.body ?? ""}
                      onChange={(event) => setConfig({ body: event.target.value })}
                    />
                  </div>
                )}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">JSON path (optional)</Label>
                  <Input
                    className="h-8!"
                    placeholder="data.version"
                    value={draft.config.jsonPath ?? ""}
                    onChange={(event) => setConfig({ jsonPath: event.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Regex (optional)</Label>
                  <Input
                    className="h-8!"
                    placeholder="version: (\\S+)"
                    value={draft.config.match ?? ""}
                    onChange={(event) => setConfig({ match: event.target.value })}
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Token (optional)</Label>
                  <Input
                    className="h-8!"
                    placeholder="${ARGOS_TRIGGER_GITHUB_TOKEN}"
                    value={draft.config.token ?? ""}
                    onChange={(event) => setConfig({ token: event.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Token header (optional)</Label>
                  <Input
                    className="h-8!"
                    placeholder="Authorization"
                    value={draft.config.tokenHeader ?? ""}
                    onChange={(event) => setConfig({ tokenHeader: event.target.value })}
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="trigger-headers" className="text-xs text-muted-foreground">
                  Headers (JSON, optional)
                </Label>
                <textarea
                  id="trigger-headers"
                  className="min-h-16 w-full rounded-md border bg-background p-3 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  placeholder='{"X-Api-Key":"${API_KEY}"}'
                  value={headersText}
                  onChange={(event) => setHeadersText(event.target.value)}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                The first poll is a baseline; only later changes start a run.
              </p>
            </div>
          )}

          {draft.type === "command" && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Command</Label>
                <Input
                  className="h-8!"
                  placeholder="gh issue list --repo owner/repo --json number,title,body"
                  value={draft.config.command ?? ""}
                  onChange={(event) => setConfig({ command: event.target.value })}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Working directory</Label>
                  <Input
                    className="h-8!"
                    placeholder="optional"
                    value={draft.config.cwd ?? ""}
                    onChange={(event) => setConfig({ cwd: event.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Every</Label>
                  <Input
                    className="h-8!"
                    placeholder="1m"
                    value={draft.config.every ?? ""}
                    onChange={(event) => setConfig({ every: event.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Timeout</Label>
                  <Input
                    className="h-8!"
                    placeholder="30s"
                    value={draft.config.timeout ?? ""}
                    onChange={(event) => setConfig({ timeout: event.target.value })}
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Regex (optional)</Label>
                <Input
                  className="h-8!"
                  placeholder="error|failed"
                  value={draft.config.match ?? ""}
                  onChange={(event) => setConfig({ match: event.target.value })}
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Switch
                  checked={draft.config.follow === true}
                  onCheckedChange={(value) => setConfig({ follow: value })}
                />
                Follow each output line instead of polling
              </label>
              <p className="text-xs text-muted-foreground">
                Runs as owner only. The command is parsed into arguments; pipes and redirection are not a shell.
              </p>
            </div>
          )}

          {draft.type === "stream" && (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">URL</Label>
                  <Input
                    className="h-8!"
                    placeholder="https://smee.io/abc123"
                    value={draft.config.url ?? ""}
                    onChange={(event) => setConfig({ url: event.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Kind</Label>
                  <Select
                    value={draft.config.kind ?? "auto"}
                    onValueChange={(value) =>
                      setConfig({ kind: value === "auto" ? undefined : (value as "sse" | "websocket") })
                    }
                  >
                    <SelectTrigger className="h-8! w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">Auto (from URL)</SelectItem>
                      <SelectItem value="sse">SSE</SelectItem>
                      <SelectItem value="websocket">WebSocket</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Event name (optional)</Label>
                  <Input
                    className="h-8!"
                    placeholder="message"
                    value={draft.config.event ?? ""}
                    onChange={(event) => setConfig({ event: event.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">JSON path (optional)</Label>
                  <Input
                    className="h-8!"
                    placeholder="body.issue.title"
                    value={draft.config.jsonPath ?? ""}
                    onChange={(event) => setConfig({ jsonPath: event.target.value })}
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Regex (optional)</Label>
                  <Input
                    className="h-8!"
                    placeholder='"action"\\s*:\\s*"([^"]+)"'
                    value={draft.config.match ?? ""}
                    onChange={(event) => setConfig({ match: event.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Token (optional)</Label>
                  <Input
                    className="h-8!"
                    placeholder="${ARGOS_TRIGGER_NTFY_TOKEN}"
                    value={draft.config.token ?? ""}
                    onChange={(event) => setConfig({ token: event.target.value })}
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="trigger-stream-token-header" className="text-xs text-muted-foreground">
                    Token header (optional)
                  </Label>
                  <Input
                    id="trigger-stream-token-header"
                    className="h-8!"
                    placeholder="Authorization"
                    value={draft.config.tokenHeader ?? ""}
                    onChange={(event) => setConfig({ tokenHeader: event.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="trigger-stream-headers" className="text-xs text-muted-foreground">
                    Headers (JSON, optional)
                  </Label>
                  <textarea
                    id="trigger-stream-headers"
                    className="min-h-16 w-full rounded-md border bg-background p-3 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    placeholder='{"X-Api-Key":"${API_KEY}"}'
                    value={headersText}
                    onChange={(event) => setHeadersText(event.target.value)}
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                smee.io works here: paste the channel URL, keep SSE, and GitHub delivers without a tunnel.
              </p>
            </div>
          )}

          {draft.type === "webhook" && (
            <p className="text-xs text-muted-foreground">
              The URL and secret are generated after saving. Send a POST with an Authorization bearer token, or let
              GitHub sign the body with X-Hub-Signature-256.
            </p>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="trigger-prompt" className="text-xs text-muted-foreground">
                Prompt
              </Label>
              <PromptTemplatePicker
                onSelect={(template) => setDraft((prev) => ({ ...prev, prompt: template.content }))}
              />
            </div>
            <textarea
              id="trigger-prompt"
              className="min-h-24 w-full rounded-md border bg-background p-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              placeholder="What should the agent do when this trigger fires?"
              value={draft.prompt}
              onChange={(event) => setDraft((prev) => ({ ...prev, prompt: event.target.value }))}
            />
            <p className="text-xs text-muted-foreground">
              Use <code>{"{{payload.body.issue.title}}"}</code> to place event fields. Without placeholders, the event
              name and JSON payload are appended.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Agent</Label>
              <AgentCombobox
                agents={agentOptions}
                value={draft.agentId}
                onValueChange={(value) => setDraft((prev) => ({ ...prev, agentId: value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Existing session (optional)</Label>
              <Button
                type="button"
                variant="outline"
                className="h-9 w-full justify-between px-3 text-left font-normal"
                onClick={() => setSessionDialogOpen(true)}
              >
                <span className="min-w-0 truncate">
                  {selectedSession?.title || draft.sessionId || "Create a new session"}
                </span>
                <Icon icon="lucide:search" className="size-4 shrink-0 opacity-50" />
              </Button>
              {draft.sessionId && (
                <button
                  type="button"
                  className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  onClick={() => {
                    setDraft((prev) => ({ ...prev, sessionId: null }));
                    setSelectedSession(null);
                  }}
                >
                  Clear session
                </button>
              )}
            </div>
          </div>

          {!draft.sessionId && (
            <div className="space-y-1.5">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="trigger-project-dir" className="text-xs text-muted-foreground">
                    Project folder (optional)
                  </Label>
                  <div className="flex gap-1.5">
                    <Input
                      id="trigger-project-dir"
                      className="h-8! min-w-0 flex-1"
                      placeholder="/path/to/project"
                      value={draft.projectDir ?? ""}
                      onChange={(event) => setDraft((prev) => ({ ...prev, projectDir: event.target.value }))}
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 shrink-0"
                      aria-label="Browse for the project folder"
                      onClick={() => void browseFolder((path) => setDraft((prev) => ({ ...prev, projectDir: path })))}
                    >
                      <Icon icon="lucide:folder-open" className="size-3.5" />
                    </Button>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="trigger-worktree-base" className="text-xs text-muted-foreground">
                    Worktree from branch (optional)
                  </Label>
                  <Input
                    id="trigger-worktree-base"
                    className="h-8!"
                    placeholder="main"
                    disabled={!draft.projectDir?.trim()}
                    value={draft.worktreeBase ?? ""}
                    onChange={(event) => setDraft((prev) => ({ ...prev, worktreeBase: event.target.value }))}
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Set a branch to give every event its own git worktree, so parallel runs do not share files.
              </p>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="trigger-run-limit" className="text-xs text-muted-foreground">
              Runs at once
            </Label>
            <RunLimitSelect
              id="trigger-run-limit"
              className="h-8! w-full"
              value={draft.sessionId ? 1 : (draft.maxConcurrent ?? null)}
              disabled={Boolean(draft.sessionId)}
              onChange={(maxConcurrent) => setDraft((prev) => ({ ...prev, maxConcurrent }))}
            />
            <p className="text-xs text-muted-foreground">
              {draft.sessionId
                ? "Events for an existing session always run one at a time."
                : "More events than this wait in a queue and start on their own, oldest first."}
            </p>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <Label className="text-xs text-muted-foreground">Trust</Label>
              <FieldHelpPopover title="Trigger trust">
                <p>
                  <span className="font-medium text-foreground">Outside content</span>: the event is untrusted and the
                  agent gets read-only tools only.
                </p>
                <p>
                  <span className="font-medium text-foreground">Owner</span>: the trigger acts as you, with the normal
                  tool set. Use it only for sources you control.
                </p>
              </FieldHelpPopover>
            </div>
            {draft.type === "command" ? (
              <p className="text-xs text-muted-foreground">Command triggers always run as owner.</p>
            ) : (
              <Select
                value={draft.trust ?? "outside"}
                onValueChange={(value) => setDraft((prev) => ({ ...prev, trust: value as "owner" | "outside" }))}
              >
                <SelectTrigger className="h-8! w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="outside">Outside content — read-only tools</SelectItem>
                  <SelectItem value="owner">Owner — full tools</SelectItem>
                </SelectContent>
              </Select>
            )}
            {acpOutside && (
              <p className="text-xs text-destructive">
                Argos cannot limit ACP agents to read-only tools. Pick an Argos agent, or owner trust if you control the
                source.
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="trigger-filter" className="text-xs text-muted-foreground">
              Filter (JSON, optional)
            </Label>
            <textarea
              id="trigger-filter"
              className="min-h-16 w-full rounded-md border bg-background p-3 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              placeholder={'{ "payload.body.action": "opened" }'}
              value={whenText}
              onChange={(event) => setWhenText(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Dotted paths with eq, ne, in, gt, gte, lt, lte, exists, contains, or regex. Events that do not match start
              no session.
            </p>
          </div>

          <Button
            size="sm"
            disabled={saving || acpOutside || !draft.name.trim() || !draft.prompt.trim()}
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save trigger"}
          </Button>
        </section>
      </div>

      <SessionPickerDialog
        open={sessionDialogOpen}
        onOpenChange={setSessionDialogOpen}
        value={draft.sessionId}
        onSelect={(session) => {
          setDraft((prev) => ({ ...prev, sessionId: session.id }));
          setSelectedSession(session);
        }}
        onClear={() => {
          setDraft((prev) => ({ ...prev, sessionId: null }));
          setSelectedSession(null);
        }}
      />
    </SettingsPageShell>
  );
}

function parseHeaders(text: string): Record<string, string> | undefined {
  if (!text.trim() || text.trim() === "{}") {
    return undefined;
  }
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Headers must be a JSON object.");
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value !== "string") {
      throw new Error(`Header "${name}" must be a string.`);
    }
    headers[name] = value;
  }
  return headers;
}

function parseWhen(text: string): Record<string, unknown> {
  if (!text.trim()) {
    return {};
  }
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("The filter must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}
