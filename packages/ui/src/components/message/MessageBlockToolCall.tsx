import { useState, useEffect, useRef } from "react";
import type { FC } from "react";
import { Icon } from "@iconify/react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { SLOW_TRANSITION } from "#/lib/motion";
import { summarizeToolCallPreview } from "@argos/shared/lib/toolCallSummary";
import { selectSession } from "#/stores/ui/session";
import { getLanguageFromFilename } from "@argos/shared/utils/codeLanguage";
import type { DisplayAssistantMessageBlock } from "#/components/chat/messageListItems";
import { createDeviceClient } from "#api/DeviceClient";
import { useMcpToolCallProgress } from "#/stores/mcpTaskProgress";
import { MessageBlockToolCallImagePreview } from "./MessageBlockToolCallImagePreview";
import { toolKind as activityToolKind } from "./activityKinds";
import type { ToolKind as ActivityKind } from "./activityKinds";
import "./MessageBlockToolCall.css";
interface MessageBlockToolCallProps {
  block: DisplayAssistantMessageBlock;
  messageId?: string;
  threadId?: string;
  /** Start with details open (as if the user clicked it); used by stories. */
  defaultExpanded?: boolean;
}
type ExpansionSource = "auto" | "manual" | null;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const coerceNumericParam = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};
type SubagentProgressTask = {
  normalizedId: string;
  taskId: string;
  title: string;
  label: string;
  slotId: string;
  sessionId?: string | null;
  targetAgentId?: string | null;
  targetAgentName: string;
  status: string;
  previewMarkdown?: string;
  updatedAt?: number;
  resultSummary?: string;
};
type NormalizedSubagentTask = SubagentProgressTask & {
  sessionId: string | null;
  targetAgentId: string | null;
};
type RawSubagentProgressTask = Partial<SubagentProgressTask> & {
  displayName?: string;
};
type SubagentProgressPayload = {
  runId: string;
  mode: "parallel" | "chain";
  tasks: Array<RawSubagentProgressTask>;
};
const parseSubagentProgress = (value: unknown): SubagentProgressPayload | null => {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }
  try {
    const parsed = JSON.parse(value) as SubagentProgressPayload;
    return Array.isArray(parsed?.tasks) ? parsed : null;
  } catch {
    return null;
  }
};
const matchesToolContractName = (toolName: string, expectedName: string): boolean =>
  toolName === expectedName || toolName.endsWith(`_${expectedName}`);
const normalizeOptionalText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const CodeBlockNode: FC<{
  node: {
    code: string;
  };
  showHeader?: boolean;
}> = ({ node }) => (
  // Theme tokens, not a JS dark flag: follows the app theme in every renderer.
  <pre className="overflow-auto rounded-md bg-background/70 p-2 font-mono text-[11.5px] leading-5 text-foreground/85">
    {node.code}
  </pre>
);
type ToolStatusVariant = "error" | "denied" | "success" | "running" | "neutral";
const resolveStatusVariant = (status: DisplayAssistantMessageBlock["status"]): ToolStatusVariant => {
  if (status === "error") {
    return "error";
  }
  if (status === "denied") {
    return "denied";
  }
  if (status === "success") {
    return "success";
  }
  if (status === "loading") {
    return "running";
  }
  return "neutral";
};
const resolveExpandedToolTitle = (
  isExpanded: boolean,
  toolCall: DisplayAssistantMessageBlock["tool_call"],
  functionLabel: string,
): string => {
  if (!isExpanded || !toolCall) {
    return "";
  }
  const toolName = functionLabel || "Tool Call";
  let serverName = toolCall.server_name?.trim() ?? "";
  if (serverName.includes("/")) {
    serverName = serverName.split("/").pop() ?? "";
  }
  if (!serverName || serverName === toolName) {
    return toolName;
  }
  return `${serverName}.${toolName}`;
};
const parseJsonParams = (raw: string): { isJson: boolean; value: unknown } => {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      isJson: false,
      value: "",
    };
  }
  try {
    return {
      isJson: true,
      value: JSON.parse(trimmed) as unknown,
    };
  } catch {
    return {
      isJson: false,
      value: trimmed,
    };
  }
};
type ToolKind = {
  isSubagentOrchestrator: boolean;
  isExecTool: boolean;
  isProcessTool: boolean;
};
const resolveToolKind = (rawToolName: string): ToolKind => ({
  isSubagentOrchestrator: rawToolName === "subagent_orchestrator",
  isExecTool: matchesToolContractName(rawToolName, "exec") || matchesToolContractName(rawToolName, "skill_run"),
  isProcessTool: matchesToolContractName(rawToolName, "process"),
});
const resolveShouldAutoExpand = (
  toolKind: ToolKind,
  status: DisplayAssistantMessageBlock["status"],
  parsedParamsRecord: Record<string, unknown> | null,
): boolean => {
  if (toolKind.isSubagentOrchestrator) {
    return status === "loading";
  }
  if (status !== "loading") {
    return false;
  }
  if (toolKind.isProcessTool) {
    return true;
  }
  if (!toolKind.isExecTool || !parsedParamsRecord) {
    return false;
  }
  if (parsedParamsRecord.background === true) {
    return true;
  }
  const timeoutMs = coerceNumericParam(parsedParamsRecord.timeoutMs);
  return timeoutMs !== null && timeoutMs >= 10_000;
};
const resolveSummaryText = (
  isSubagentOrchestrator: boolean,
  block: DisplayAssistantMessageBlock,
  paramsText: string,
  functionLabel: string,
): string => {
  if (isSubagentOrchestrator) {
    const progress =
      parseSubagentProgress(block.extra?.subagentProgress) ?? parseSubagentProgress(block.extra?.subagentFinal);
    if (progress) {
      return `${progress.mode} - ${progress.tasks.length} tasks`;
    }
  }
  const raw = paramsText.trim();
  if (!raw) {
    return "";
  }
  return summarizeToolCallPreview(raw, {
    toolName: functionLabel,
  });
};
const resolveSubagentTasks = (block: DisplayAssistantMessageBlock): Array<NormalizedSubagentTask> => {
  const progress =
    parseSubagentProgress(block.extra?.subagentProgress) ?? parseSubagentProgress(block.extra?.subagentFinal);
  return (progress?.tasks ?? []).map((task, index) => {
    const slotId = normalizeOptionalText(task.slotId);
    const displayName = normalizeOptionalText(task.displayName);
    const normalizedId = normalizeOptionalText(task.taskId) || slotId || `subagent-task-${index + 1}`;
    const label = displayName || slotId || "Unnamed Task";
    const title = normalizeOptionalText(task.title);
    return {
      ...task,
      normalizedId,
      taskId: normalizedId,
      title,
      label,
      slotId: slotId || normalizedId,
      sessionId: typeof task.sessionId === "string" ? task.sessionId : (task.sessionId ?? null),
      targetAgentId: typeof task.targetAgentId === "string" ? task.targetAgentId : (task.targetAgentId ?? null),
      targetAgentName: normalizeOptionalText(task.targetAgentName) || displayName || "Unnamed Agent",
      status: normalizeOptionalText(task.status) || "running",
    };
  });
};
type ToolDiffData = {
  originalCode: string;
  updatedCode: string;
  language?: string;
  replacements?: number;
};
const resolveIsDiffTool = (name: string, status: DisplayAssistantMessageBlock["status"]): boolean => {
  const normalized = name.replaceAll(/[_-]/g, "").toLowerCase();
  if (status !== "success") {
    return false;
  }
  return normalized === "edittext" || normalized === "textreplace";
};
const resolveDiffData = (isDiffTool: boolean, hasResponse: boolean, responseText: string): ToolDiffData | null => {
  if (!isDiffTool || !hasResponse) {
    return null;
  }
  try {
    const parsed = JSON.parse(responseText) as {
      success?: boolean;
      originalCode?: unknown;
      updatedCode?: unknown;
      language?: unknown;
      replacements?: unknown;
    };
    if (parsed.success === true && typeof parsed.originalCode === "string" && typeof parsed.updatedCode === "string") {
      return {
        originalCode: parsed.originalCode,
        updatedCode: parsed.updatedCode,
        language: typeof parsed.language === "string" ? parsed.language : undefined,
        replacements: typeof parsed.replacements === "number" ? parsed.replacements : undefined,
      };
    }
  } catch {}
  return null;
};
const resolveParamsPath = (paramsText: string): string => {
  if (!paramsText) {
    return "";
  }
  try {
    const parsed = JSON.parse(paramsText) as {
      path?: unknown;
    };
    if (parsed && typeof parsed.path === "string") {
      return parsed.path;
    }
  } catch {}
  return "";
};
const resolveResponseLayoutClass = (hasDiff: boolean): string => {
  if (hasDiff) {
    return "grid max-h-72 min-w-0 flex-1 grid-rows-[auto_minmax(0,1fr)_auto] gap-1.5";
  }
  return "space-y-2 flex-1 min-w-0";
};
const getSubagentStatusClass = (status: string): string => {
  if (status === "completed") {
    return "bg-emerald-500/10 text-emerald-600";
  }
  if (status === "error" || status === "cancelled") {
    return "bg-destructive/10 text-destructive";
  }
  if (status.startsWith("waiting")) {
    return "bg-amber-500/10 text-amber-600";
  }
  return "bg-muted text-muted-foreground";
};
const getSubagentStatusLabel = (status: string): string => {
  switch (status) {
    case "completed":
      return "Completed";
    case "error":
      return "Error";
    case "cancelled":
      return "Cancelled";
    case "waiting_permission":
      return "Waiting Permission";
    case "waiting_question":
      return "Waiting Question";
    case "running":
      return "Running";
    case "queued":
      return "Queued";
    default:
      return status;
  }
};
/** Kind icons, shared vocabulary with the activity summary line. */
const KIND_ICON: Record<ActivityKind, string> = {
  command: "lucide:terminal",
  read: "lucide:file-text",
  search: "lucide:search",
  write: "lucide:pencil-line",
  tool: "lucide:wrench",
};

/*
 * One quiet row per call, in the same voice as the summary line above it:
 * kind icon · tool name (dim) · what it touched (mono, bright). No pill
 * chrome; a soft hover wash and a chevron say it opens. Running calls
 * shimmer their name; failures turn the icon and name red.
 */
const ToolCallTrigger = ({
  statusVariant,
  kind,
  displayFunctionName,
  summaryText,
  hasImagePreviews,
  imagePreviewCount,
  mcpProgressMessage,
  isExpanded,
  onToggle,
}: {
  statusVariant: ToolStatusVariant;
  kind: ActivityKind;
  displayFunctionName: string;
  summaryText: string;
  hasImagePreviews: boolean;
  imagePreviewCount: number;
  mcpProgressMessage: string | null;
  isExpanded: boolean;
  onToggle: () => void;
}) => {
  const isRunning = statusVariant === "running";
  // Denied reads as a failure too, matching the red phrase in the summary line.
  const isError = statusVariant === "error" || statusVariant === "denied";
  return (
    <div
      data-testid="tool-call-trigger"
      data-status={statusVariant}
      className="group/tool -mx-1.5 flex w-[calc(100%+0.75rem)] min-w-0 max-w-[calc(100%+0.75rem)] cursor-pointer items-center gap-2 rounded-md px-1.5 py-0.5 text-[12px] leading-5 select-none transition-colors duration-150 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
      onClick={onToggle}
      role="button"
      tabIndex={0}
      aria-expanded={isExpanded}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onToggle();
        }
      }}
    >
      <Icon
        icon={statusVariant === "denied" ? "lucide:ban" : isError ? "lucide:circle-alert" : KIND_ICON[kind]}
        aria-hidden="true"
        className={`h-3.5 w-3.5 shrink-0 ${isError ? "text-destructive" : "text-muted-foreground/70"}`}
      />
      {isRunning && (
        <span data-testid="tool-call-running-indicator" className="sr-only">
          Running
        </span>
      )}
      <div className="tool-call-labels flex min-w-0 flex-1 items-baseline gap-2">
        <span
          data-testid="tool-call-name"
          className={`shrink-0 ${isRunning ? "chat-shimmer" : isError ? "text-destructive" : "text-muted-foreground"}`}
        >
          {displayFunctionName}
        </span>
        {summaryText && (
          <span
            data-testid="tool-call-summary"
            className="min-w-0 truncate font-mono text-[11.5px] text-foreground/80"
            title={summaryText}
          >
            {summaryText}
          </span>
        )}
        {mcpProgressMessage && (
          <span
            data-testid="tool-call-mcp-progress"
            className="max-w-48 truncate text-[11px] text-muted-foreground"
            title={mcpProgressMessage}
          >
            {mcpProgressMessage}
          </span>
        )}
      </div>
      {hasImagePreviews && (
        <span
          data-testid="tool-call-image-badge"
          className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"
          title={`${imagePreviewCount} image(s)`}
        >
          <Icon icon="lucide:image" className="h-3 w-3" />
          {imagePreviewCount}
        </span>
      )}
      <Icon
        icon="lucide:chevron-right"
        aria-hidden="true"
        className={`h-3 w-3 shrink-0 text-muted-foreground transition-[opacity,transform] duration-200 ${isExpanded ? "rotate-90 opacity-70" : "opacity-0 group-hover/tool:opacity-70 group-focus-visible/tool:opacity-70"}`}
      />
    </div>
  );
};
const SubagentTaskList = ({
  tasks,
  onOpen,
}: {
  tasks: Array<NormalizedSubagentTask>;
  onOpen: (task: NormalizedSubagentTask) => void;
}) => (
  <div className="flex flex-col gap-1.5">
    {tasks.map((task) => (
      <button
        key={task.normalizedId}
        data-testid="subagent-task-trigger"
        type="button"
        disabled={!task.sessionId}
        className={[
          "tool-call-pill inline-flex w-full min-h-7 border rounded-lg items-center gap-2 px-2 py-1.5 text-xs leading-4 transition-colors overflow-hidden",
          task.sessionId ? "bg-background hover:bg-accent/60" : "cursor-default bg-background/80 opacity-70",
        ].join(" ")}
        onClick={(e) => {
          e.stopPropagation();
          onOpen(task);
        }}
      >
        <span
          className={[
            "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium",
            getSubagentStatusClass(task.status),
          ].join(" ")}
        >
          {getSubagentStatusLabel(task.status)}
        </span>
        <span className="shrink-0 font-semibold text-foreground">{task.targetAgentName}</span>
        <span className="text-muted-foreground">·</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{task.title || task.label}</span>
        {task.sessionId && <Icon icon="lucide:chevron-right" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
      </button>
    ))}
  </div>
);
/*
 * Details panel: one soft surface, Input above Output, split by a hairline.
 * Input reads as fields ("command  bun test"), not a JSON blob; output is
 * plain mono text. Headers are small muted labels with an icon-only copy.
 */
const CopyButton = ({ copyText, label, onCopy }: { copyText: string; label: string; onCopy: () => void }) => {
  const copied = copyText !== "Copy";
  return (
    <button
      type="button"
      aria-label={copied ? "Copied" : `Copy ${label.toLowerCase()}`}
      title={copied ? "Copied" : "Copy"}
      className="-m-1 rounded p-1 text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
      onClick={(e) => {
        e.stopPropagation();
        onCopy();
      }}
    >
      <Icon icon={copied ? "lucide:check" : "lucide:copy"} className={`h-3 w-3 ${copied ? "text-emerald-500" : ""}`} />
    </button>
  );
};

const SectionHeader = ({ label, copyText, onCopy }: { label: string; copyText: string; onCopy: () => void }) => (
  <div className="flex items-center justify-between gap-2">
    <h5 className="text-[11px] font-medium text-muted-foreground">{label}</h5>
    <CopyButton copyText={copyText} label={label} onCopy={onCopy} />
  </div>
);

// Terminal escape sequences (colors, cursor moves) in tool output.
const ESC = String.fromCharCode(27);
// ESC + CSI ("[" params final), or ESC + a single Fe byte. No backslashes:
// "[[]" is a class holding a literal "[".
const ANSI_ESCAPE_RE = new RegExp(`${ESC}(?:[[][0-?]*[ -/]*[@-~]|[@-Z^_])`, "g");
/** Terminal output without escape codes, which would otherwise print as `[32m`. */
const stripAnsi = (text: string): string => text.replaceAll(ANSI_ESCAPE_RE, "");

const formatParamValue = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value, null, 2);

const ToolCallParamsSection = ({
  copyText,
  onCopy,
  paramsText,
  paramsRecord,
}: {
  copyText: string;
  onCopy: () => void;
  paramsText: string;
  paramsRecord: Record<string, unknown> | null;
}) => {
  const entries = paramsRecord ? Object.entries(paramsRecord) : [];
  return (
    <section className="flex min-w-0 flex-col gap-1.5 px-3 py-2.5">
      <SectionHeader label="Input" copyText={copyText} onCopy={onCopy} />
      <div data-testid="tool-call-params" className="max-h-40 min-h-0 overflow-auto">
        {entries.length > 0 ? (
          <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-[11.5px] leading-5">
            {entries.map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="text-muted-foreground">{key}</dt>
                <dd className="font-mono whitespace-pre-wrap wrap-break-word text-foreground/85">
                  {formatParamValue(value)}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <pre className="font-mono text-[11.5px] leading-5 whitespace-pre-wrap wrap-break-word text-foreground/85">
            {paramsText}
          </pre>
        )}
      </div>
    </section>
  );
};
const RESPONSE_LABEL: Record<ToolStatusVariant, string> = {
  error: "Error",
  denied: "Denied",
  success: "Output",
  running: "Output",
  neutral: "Output",
};

/**
 * What the Output slot says when there's no response: still running, failed
 * silently, or (for a call with nothing at all to show) an explicit "nothing
 * here" so an opened panel is never blank.
 */
const ToolCallEmptyOutput = ({
  statusVariant,
  hasOtherContent,
}: {
  statusVariant: ToolStatusVariant;
  hasOtherContent: boolean;
}) => {
  const message =
    statusVariant === "running"
      ? "Waiting for output…"
      : statusVariant === "error" || statusVariant === "denied"
        ? "Stopped without output."
        : hasOtherContent
          ? null
          : "No input or output.";
  if (!message) {
    return null;
  }
  return (
    <section className="flex flex-col gap-1.5 px-3 py-2.5">
      {hasOtherContent && (
        <h5 className="text-[11px] font-medium text-muted-foreground">{RESPONSE_LABEL[statusVariant]}</h5>
      )}
      <p
        data-testid="tool-call-empty-output"
        className={`text-[11.5px] ${statusVariant === "running" ? "chat-shimmer" : "text-muted-foreground"}`}
      >
        {message}
      </p>
    </section>
  );
};

const ToolCallResponseSection = ({
  layoutClass,
  isTerminalTool,
  statusVariant,
  copyText,
  onCopy,
  diffData,
  diffLanguage,
  responseText,
}: {
  layoutClass: string;
  isTerminalTool: boolean;
  statusVariant: ToolStatusVariant;
  copyText: string;
  onCopy: () => void;
  diffData: ToolDiffData | null;
  diffLanguage: string | undefined;
  responseText: string;
}) => (
  <section className={`px-3 py-2.5 ${layoutClass}`}>
    <SectionHeader
      label={
        isTerminalTool && RESPONSE_LABEL[statusVariant] === "Output" ? "Terminal output" : RESPONSE_LABEL[statusVariant]
      }
      copyText={copyText}
      onCopy={onCopy}
    />
    {diffData ? (
      <>
        <div className="min-h-0 overflow-auto rounded-md">
          <CodeBlockNode
            node={
              {
                code: diffData.updatedCode,
                language: diffLanguage,
              } as {
                code: string;
                language: string;
              }
            }
            showHeader={false}
          />
        </div>
        {diffData.replacements !== undefined && (
          <div className="text-[11px] text-muted-foreground">{diffData.replacements} replacement(s)</div>
        )}
      </>
    ) : (
      <pre
        data-testid="tool-call-response"
        className={`max-h-64 overflow-auto font-mono text-[11.5px] leading-5 whitespace-pre-wrap wrap-break-word ${statusVariant === "error" || statusVariant === "denied" ? "text-destructive/90" : "text-foreground/80"}`}
      >
        {stripAnsi(responseText)}
      </pre>
    )}
  </section>
);
const MessageBlockToolCallBase: FC<MessageBlockToolCallProps> = ({ block, defaultExpanded = false }) => {
  const deviceClient = createDeviceClient();
  const [isExpanded, setIsExpanded] = useState(defaultExpanded);
  const [expansionSource, setExpansionSource] = useState<ExpansionSource>(defaultExpanded ? "manual" : null);
  const [autoExpandDismissed, setAutoExpandDismissed] = useState(false);
  const [paramsCopyText, setParamsCopyText] = useState("Copy");
  const [responseCopyText, setResponseCopyText] = useState("Copy");
  const paramsCopyResetTimerRef = useRef<number | null>(null);
  const responseCopyResetTimerRef = useRef<number | null>(null);
  const statusVariant = resolveStatusVariant(block.status);
  const functionLabel = block.tool_call?.name ?? "";
  const displayFunctionName = functionLabel || "Tool Call";
  const expandedToolTitle = resolveExpandedToolTitle(isExpanded, block.tool_call, functionLabel);
  const paramsText = block.tool_call?.params ?? "";
  const responseText = block.tool_call?.response ?? "";
  const hasParams = paramsText.trim().length > 0;
  const hasResponse = responseText.trim().length > 0;
  const imagePreviews = (block.tool_call?.imagePreviews ?? []).filter(
    (preview) =>
      typeof preview.data === "string" &&
      preview.data.trim().length > 0 &&
      typeof preview.mimeType === "string" &&
      preview.mimeType.trim().length > 0,
  );
  const hasImagePreviews = imagePreviews.length > 0;
  const parsedParams = parseJsonParams(paramsText);
  const parsedParamsRecord = isRecord(parsedParams.value) ? parsedParams.value : null;
  const rawToolName = block.tool_call?.name?.trim().toLowerCase() ?? "";
  const toolKind = resolveToolKind(rawToolName);
  const isTerminalTool = toolKind.isExecTool || toolKind.isProcessTool;
  const shouldAutoExpand = resolveShouldAutoExpand(toolKind, block.status, parsedParamsRecord);
  const toolCallIdentity = block.tool_call?.id ?? `${block.tool_call?.name ?? "tool"}:${block.timestamp}`;
  const summaryText = resolveSummaryText(toolKind.isSubagentOrchestrator, block, paramsText, functionLabel);
  const subagentTasks = resolveSubagentTasks(block);
  const kind = activityToolKind(block);
  // Live MCP task-augmented tool progress (mcp:tool-call-progress), matched by
  // the block's LLM tool-call id; shown while the block is still running.
  const mcpProgress = useMcpToolCallProgress(block.tool_call?.id ?? null);
  const mcpProgressMessage =
    statusVariant === "running" ? (mcpProgress?.statusMessage ?? mcpProgress?.status ?? null) : null;
  const isDiffTool = resolveIsDiffTool(block.tool_call?.name ?? "", block.status);
  const diffData = resolveDiffData(isDiffTool, hasResponse, responseText);
  const paramsPath = resolveParamsPath(paramsText);
  const diffLanguage = diffData?.language || getLanguageFromFilename(paramsPath);
  const hasDiff = Boolean(diffData);
  const responseLayoutClass = resolveResponseLayoutClass(hasDiff);
  const resetExpansionState = () => {
    setIsExpanded(false);
    setExpansionSource(null);
    setAutoExpandDismissed(false);
  };
  const syncAutoExpansionState = (
    status: DisplayAssistantMessageBlock["status"],
    autoExpandable: boolean,
    previousStatus?: DisplayAssistantMessageBlock["status"],
  ) => {
    if (status === "loading" && autoExpandable && !autoExpandDismissed && !isExpanded) {
      setIsExpanded(true);
      setExpansionSource("auto");
      return;
    }
    if (previousStatus === "loading" && status !== "loading" && expansionSource === "auto") {
      setIsExpanded(false);
      setExpansionSource(null);
      setAutoExpandDismissed(false);
      return;
    }
    if (status !== "loading" && expansionSource !== "manual") {
      setAutoExpandDismissed(false);
    }
  };
  const prevIdentityRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (prevIdentityRef.current !== undefined && toolCallIdentity !== prevIdentityRef.current) {
      resetExpansionState();
      syncAutoExpansionState(block.status, shouldAutoExpand);
    }
    prevIdentityRef.current = toolCallIdentity;
  }, [toolCallIdentity, block.status, shouldAutoExpand, resetExpansionState, syncAutoExpansionState]);

  // Status/auto-expand transition sync (adjusted during render so the React
  // Compiler can track it). Mirrors syncAutoExpansionState with the previous
  // status captured across renders.
  const [autoExpandSyncStatus, setAutoExpandSyncStatus] = useState<DisplayAssistantMessageBlock["status"] | undefined>(
    undefined,
  );
  const [autoExpandSyncShouldAutoExpand, setAutoExpandSyncShouldAutoExpand] = useState(shouldAutoExpand);
  if (autoExpandSyncStatus !== block.status || autoExpandSyncShouldAutoExpand !== shouldAutoExpand) {
    const previousStatus = autoExpandSyncStatus;
    setAutoExpandSyncStatus(block.status);
    setAutoExpandSyncShouldAutoExpand(shouldAutoExpand);
    if (block.status === "loading" && shouldAutoExpand && !autoExpandDismissed && !isExpanded) {
      setIsExpanded(true);
      setExpansionSource("auto");
    } else if (previousStatus === "loading" && block.status !== "loading" && expansionSource === "auto") {
      setIsExpanded(false);
      setExpansionSource(null);
      setAutoExpandDismissed(false);
    }
    if (block.status !== "loading" && expansionSource !== "manual") {
      setAutoExpandDismissed(false);
    }
  }
  const toggleExpanded = () => {
    if (isExpanded) {
      if (block.status === "loading" && shouldAutoExpand) {
        setAutoExpandDismissed(true);
      }
      setIsExpanded(false);
      setExpansionSource(null);
      return;
    }
    setIsExpanded(true);
    setExpansionSource("manual");
  };
  const copyParams = async () => {
    if (!hasParams) {
      return;
    }
    try {
      deviceClient.copyText(paramsText);
      setParamsCopyText("Copied!");
      if (paramsCopyResetTimerRef.current !== null) {
        window.clearTimeout(paramsCopyResetTimerRef.current);
      }
      paramsCopyResetTimerRef.current = window.setTimeout(() => {
        setParamsCopyText("Copy");
        paramsCopyResetTimerRef.current = null;
      }, 2000);
    } catch {}
  };
  const copyResponse = async () => {
    if (!hasResponse) {
      return;
    }
    try {
      deviceClient.copyText(responseText);
      setResponseCopyText("Copied!");
      if (responseCopyResetTimerRef.current !== null) {
        window.clearTimeout(responseCopyResetTimerRef.current);
      }
      responseCopyResetTimerRef.current = window.setTimeout(() => {
        setResponseCopyText("Copy");
        responseCopyResetTimerRef.current = null;
      }, 2000);
    } catch {}
  };
  const handleSubagentSessionOpen = (task: NormalizedSubagentTask) => {
    if (!task.sessionId) {
      return;
    }
    void selectSession(task.sessionId);
  };
  useEffect(() => {
    return () => {
      if (paramsCopyResetTimerRef.current !== null) {
        window.clearTimeout(paramsCopyResetTimerRef.current);
        paramsCopyResetTimerRef.current = null;
      }
      if (responseCopyResetTimerRef.current !== null) {
        window.clearTimeout(responseCopyResetTimerRef.current);
        responseCopyResetTimerRef.current = null;
      }
    };
  }, []);
  return (
    <div className="relative flex flex-col w-full">
      <ToolCallTrigger
        statusVariant={statusVariant}
        kind={kind}
        displayFunctionName={displayFunctionName}
        summaryText={summaryText}
        hasImagePreviews={hasImagePreviews}
        imagePreviewCount={imagePreviews.length}
        mcpProgressMessage={mcpProgressMessage}
        isExpanded={isExpanded}
        onToggle={toggleExpanded}
      />

      <AnimatePresence initial={false} mode="popLayout">
        {isExpanded && (
          <m.div
            key="details"
            layout="position"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={SLOW_TRANSITION}
            className="overflow-hidden"
          >
            <div
              data-testid="tool-call-details"
              className="mt-1 mb-2 w-full overflow-hidden rounded-lg border border-border/50 bg-muted/30 text-card-foreground"
            >
              {toolKind.isSubagentOrchestrator ? (
                <div className="px-3 py-2.5">
                  <SubagentTaskList tasks={subagentTasks} onOpen={handleSubagentSessionOpen} />
                </div>
              ) : (
                <div className="flex flex-col divide-y divide-border/50">
                  {expandedToolTitle && expandedToolTitle !== displayFunctionName && (
                    <div
                      data-testid="tool-call-expanded-title"
                      className="truncate px-3 py-2 font-mono text-[11px] text-muted-foreground"
                    >
                      {expandedToolTitle}
                    </div>
                  )}

                  {hasParams && (
                    <ToolCallParamsSection
                      copyText={paramsCopyText}
                      onCopy={() => void copyParams()}
                      paramsText={paramsText}
                      paramsRecord={parsedParamsRecord}
                    />
                  )}

                  {hasResponse && (
                    <ToolCallResponseSection
                      layoutClass={responseLayoutClass}
                      isTerminalTool={isTerminalTool}
                      statusVariant={statusVariant}
                      copyText={responseCopyText}
                      onCopy={() => void copyResponse()}
                      diffData={diffData}
                      diffLanguage={diffLanguage}
                      responseText={responseText}
                    />
                  )}

                  {!hasResponse && (
                    <ToolCallEmptyOutput
                      statusVariant={statusVariant}
                      hasOtherContent={hasParams || hasImagePreviews}
                    />
                  )}

                  {hasImagePreviews && (
                    <div className="px-3 py-2.5">
                      <MessageBlockToolCallImagePreview previews={imagePreviews} />
                    </div>
                  )}
                </div>
              )}
            </div>
          </m.div>
        )}
      </AnimatePresence>
    </div>
  );
};
const MessageBlockToolCall = MessageBlockToolCallBase;
export default MessageBlockToolCall;
