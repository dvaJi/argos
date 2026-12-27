import { useEffect, useRef, useState } from "react";
import { Icon } from "@iconify/react";
import { Alert, AlertDescription, AlertTitle } from "#shadcn/components/ui/alert";
import { Badge } from "#shadcn/components/ui/badge";
import { Button } from "#shadcn/components/ui/button";
import { Spinner } from "#shadcn/components/ui/spinner";
import { Textarea } from "#shadcn/components/ui/textarea";
import { createConfigClient } from "#api/ConfigClient";
import { toast } from "#/components/use-toast";
import type { ArgosAgentChatContext, ArgosAgentProposal } from "@argos/shared/lib/argosAgentChat";
import type { ArgosAgentDefinition } from "@argos/shared/lib/argosAgentChat";
import type { AgentConfigForm } from "#/lib/argosAgentForm";
import { buildFormFromDefinition, computeAgentProposalChanges, resolveAgentChatModel } from "#/lib/argosAgentChat";

const configClient = createConfigClient();

type ChatEntry = {
  id: string;
  role: "user" | "assistant";
  content: string;
  proposal?: ArgosAgentProposal | null;
  applied?: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const makeEntryId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

const EMPTY_FORM_FOR_CREATE = buildFormFromDefinition({ name: "" });

export type ArgosAgentChatPanelProps = {
  mode: "create" | "edit";
  currentDefinition: ArgosAgentDefinition | null;
  currentForm: AgentConfigForm | null;
  models: ArgosAgentChatContext["models"];
  tools: ArgosAgentChatContext["tools"];
  agents: ArgosAgentChatContext["agents"];
  getModelLabel: (providerId: string, modelId: string) => string;
  onClose: () => void;
  onApplyEdit: (definition: ArgosAgentDefinition) => void;
  onApplyCreate: (definition: ArgosAgentDefinition) => Promise<void>;
};

export default function ArgosAgentChatPanel({
  mode,
  currentDefinition,
  currentForm,
  models,
  tools,
  agents,
  getModelLabel,
  onClose,
  onApplyEdit,
  onApplyCreate,
}: ArgosAgentChatPanelProps) {
  const [entries, setEntries] = useState<Array<ChatEntry>>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mcpServers, setMcpServers] = useState<ArgosAgentChatContext["mcpServers"]>([]);
  const [promptTemplates, setPromptTemplates] = useState<ArgosAgentChatContext["promptTemplates"]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);

  const model = resolveAgentChatModel(currentDefinition?.config, models);

  useEffect(() => {
    let mounted = true;
    void Promise.allSettled([configClient.getMcpServers(), configClient.getSystemPrompts()]).then(
      ([serversResult, promptsResult]) => {
        if (!mounted) {
          return;
        }
        if (serversResult.status === "fulfilled" && isRecord(serversResult.value)) {
          setMcpServers(
            Object.entries(serversResult.value).map(([id, raw]) => {
              const record = isRecord(raw) ? raw : {};
              return {
                id,
                name: typeof record.name === "string" ? record.name : id,
                description: typeof record.description === "string" ? record.description : undefined,
                enabled: record.enabled !== false,
              };
            }),
          );
        }
        if (promptsResult.status === "fulfilled" && Array.isArray(promptsResult.value)) {
          setPromptTemplates(
            promptsResult.value.flatMap((prompt) => {
              if (!isRecord(prompt) || typeof prompt.name !== "string") {
                return [];
              }
              return [{ name: prompt.name }];
            }),
          );
        }
      },
    );
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    const node = scrollRef.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
    }
  });

  const submit = async () => {
    const text = draft.trim();
    if (!text || sending || !model) {
      return;
    }
    const userEntry: ChatEntry = { id: makeEntryId(), role: "user", content: text };
    const nextEntries = [...entries, userEntry];
    setEntries(nextEntries);
    setDraft("");
    setError(null);
    setSending(true);
    try {
      const request: Parameters<typeof configClient.chatArgosAgent>[0] = {
        mode,
        messages: nextEntries.map((entry) => ({ role: entry.role, content: entry.content })),
        current: currentDefinition,
        context: {
          models,
          mcpServers,
          tools,
          agents,
          promptTemplates,
        },
      };
      if (model) {
        request.providerId = model.providerId;
        request.modelId = model.modelId;
      }
      const result = await configClient.chatArgosAgent(request);
      setEntries([
        ...nextEntries,
        {
          id: makeEntryId(),
          role: "assistant",
          content: result.reply,
          proposal: result.proposal,
        },
      ]);
    } catch (error_) {
      setError(errorMessage(error_));
    }
    setSending(false);
  };

  const applyProposal = async (entry: ChatEntry) => {
    if (!entry.proposal || applyingId) {
      return;
    }
    setApplyingId(entry.id);
    setError(null);
    try {
      if (mode === "create") {
        await onApplyCreate(entry.proposal.definition);
        toast({ title: `${entry.proposal.definition.name} created` });
      } else {
        onApplyEdit(entry.proposal.definition);
        toast({ title: "Proposal applied to the form", description: "Review the changes and save to keep them." });
      }
      setEntries((current) => current.map((item) => (item.id === entry.id ? { ...item, applied: true } : item)));
    } catch (error_) {
      setError(errorMessage(error_));
    }
    setApplyingId(null);
  };

  return (
    <aside
      data-testid="argos-agent-chat-panel"
      aria-label="Agent settings chat"
      className="flex w-[380px] shrink-0 flex-col border-l bg-background"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Icon icon="lucide:sparkles" className="size-4 text-primary" />
            <h2 className="text-sm font-semibold">{mode === "create" ? "Create with chat" : "Edit with chat"}</h2>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {mode === "edit" && currentDefinition?.name ? currentDefinition.name : "Describe the agent you want"}
          </p>
        </div>
        <Button size="icon-sm" variant="ghost" aria-label="Close agent chat" onClick={onClose}>
          <Icon icon="lucide:x" />
        </Button>
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2 text-xs text-muted-foreground">
        <span className="truncate">
          {model ? (
            <>
              Chatting with{" "}
              <span className="font-medium text-foreground">
                {getModelLabel(model.providerId, model.modelId) || `${model.providerId}/${model.modelId}`}
              </span>
            </>
          ) : (
            "No chat model configured"
          )}
        </span>
        {model && (
          <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
            {model.providerId}
          </Badge>
        )}
      </div>

      <div ref={scrollRef} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
        {entries.length === 0 && (
          <div className="rounded-xl border border-dashed px-4 py-5 text-sm">
            <p className="font-medium">
              {mode === "create" ? "What should this agent do?" : "What would you like to change?"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Mention models, tools, MCP servers, permissions, memory, subagents, or its system prompt. You will review
              a diff before anything is applied.
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {(mode === "create"
                ? ["Set up a code reviewer for this repo", "Create a research agent with web search"]
                : ["Make it ask before running commands", "Add memory and a reviewer subagent"]
              ).map((example) => (
                <button
                  key={example}
                  type="button"
                  className="rounded-full border px-2.5 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
                  onClick={() => setDraft(example)}
                >
                  {example}
                </button>
              ))}
            </div>
          </div>
        )}

        {entries.map((entry) => (
          <div key={entry.id} className="flex flex-col gap-2">
            <div
              className={
                entry.role === "user"
                  ? "ml-8 rounded-xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground"
                  : "mr-2 rounded-xl rounded-bl-sm border bg-muted/40 px-3 py-2 text-sm"
              }
            >
              <div className="whitespace-pre-wrap">{entry.content}</div>
            </div>
            {entry.role === "assistant" && entry.proposal && (
              <ProposalCard
                beforeForm={mode === "edit" && currentForm ? currentForm : EMPTY_FORM_FOR_CREATE}
                proposal={entry.proposal}
                applied={entry.applied === true}
                applying={applyingId === entry.id}
                disabled={applyingId !== null}
                mode={mode}
                getModelLabel={getModelLabel}
                onApply={() => void applyProposal(entry)}
              />
            )}
          </div>
        ))}

        {sending && (
          <div className="mr-2 flex items-center gap-2 rounded-xl border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            <Spinner />
            Thinking about the agent settings…
          </div>
        )}

        {error && (
          <Alert variant="destructive">
            <AlertTitle>Chat failed</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>

      <form
        className="flex shrink-0 flex-col gap-2 border-t px-4 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {!model && (
          <p className="text-xs text-amber-700 dark:text-amber-400">
            Enable a chat model first, then come back to create or edit this agent with chat.
          </p>
        )}
        <Textarea
          aria-label="Chat message"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void submit();
            }
          }}
          placeholder={mode === "create" ? "Describe the agent you want…" : "Ask for a change…"}
          className="min-h-20 resize-none text-sm"
          disabled={sending}
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground">Enter to send · Shift+Enter for a new line</span>
          <Button type="submit" size="sm" disabled={!draft.trim() || sending || !model}>
            {sending && <Spinner />}
            Send
          </Button>
        </div>
      </form>
    </aside>
  );
}

function ProposalCard({
  beforeForm,
  proposal,
  applied,
  applying,
  disabled,
  mode,
  getModelLabel,
  onApply,
}: {
  beforeForm: AgentConfigForm;
  proposal: ArgosAgentProposal;
  applied: boolean;
  applying: boolean;
  disabled: boolean;
  mode: "create" | "edit";
  getModelLabel: (providerId: string, modelId: string) => string;
  onApply: () => void;
}) {
  const changes = computeAgentProposalChanges(beforeForm, buildFormFromDefinition(proposal.definition), getModelLabel);
  return (
    <section
      data-testid="argos-agent-chat-proposal"
      className="rounded-xl border bg-card shadow-sm"
      aria-label="Agent proposal"
    >
      <div className="flex flex-col gap-1 border-b px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold tracking-wide uppercase">
            Proposed {mode === "create" ? "agent" : "changes"}
          </h3>
          <Badge variant={applied ? "secondary" : "outline"}>
            {applied ? "Applied" : `${changes.length} change${changes.length === 1 ? "" : "s"}`}
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">{proposal.summary}</p>
      </div>

      {changes.length === 0 ? (
        <p className="px-3 py-3 text-xs text-muted-foreground">No configuration changes in this proposal.</p>
      ) : (
        <div className="flex max-h-[360px] flex-col gap-3 overflow-y-auto px-3 py-3">
          {changes.map((change) => (
            <div key={change.id} className="flex flex-col gap-1">
              <div className="text-xs font-medium">{change.label}</div>
              <pre className="overflow-x-auto rounded-lg border bg-muted/30 py-1.5 font-mono text-[11px] leading-relaxed">
                {change.lines.map((line, index) => (
                  <div
                    key={`${index}-${line.type}`}
                    className={
                      line.type === "add"
                        ? "bg-emerald-500/10 px-2 text-emerald-700 dark:text-emerald-300"
                        : line.type === "remove"
                          ? "bg-red-500/10 px-2 text-red-700 line-through decoration-red-500/50 dark:text-red-300"
                          : "px-2 text-muted-foreground"
                    }
                  >
                    <span className="mr-1 inline-block w-2 select-none">
                      {line.type === "add" ? "+" : line.type === "remove" ? "-" : " "}
                    </span>
                    {line.text || " "}
                  </div>
                ))}
              </pre>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center justify-end gap-2 border-t px-3 py-2.5">
        <Button size="sm" disabled={disabled || applied} onClick={onApply}>
          {applying && <Spinner />}
          {applied ? (mode === "create" ? "Created" : "Applied") : mode === "create" ? "Create agent" : "Apply to form"}
        </Button>
      </div>
    </section>
  );
}
