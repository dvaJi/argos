import { arch, platform, release } from "node:os";
import type { IssueReport } from "@argos/shared-contracts/routes";
import type { ChatMessageRecord, SessionWithState } from "@argos/shared/types/agent-interface";
import { resolveDaemonVersion } from "../version";
import { detectInstallKind } from "../update";
import { getCapturedLogs, getDaemonLogFilePath, getLogsInWindow } from "./logCapture";
import { redactText } from "./redact";

export interface IssueReportSessionPort {
  get(sessionId: string): Promise<SessionWithState | null>;
  getMessage?(messageId: string): Promise<ChatMessageRecord | null>;
  listMessages?(sessionId: string): Promise<Array<ChatMessageRecord>>;
}

const MAX_LOG_LINES = 300;
const MAX_PROMPT_CHARS = 2000;
/** Log lines from before the turn started rarely matter beyond this. */
const LOG_LEAD_MS = 30_000;
const LOG_TAIL_MS = 10_000;

function parseJson(value: string | undefined | null): unknown {
  if (!value) {
    return null;
  }
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readString(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === "string" && value ? value : null;
}

function extractError(message: ChatMessageRecord): IssueReport["error"] {
  const metadata = asRecord(parseJson(message.metadata));
  const stored = asRecord(metadata?.error);
  const blocks = parseJson(message.content);
  const errorBlock = Array.isArray(blocks)
    ? [...blocks].reverse().find((block) => asRecord(block)?.type === "error")
    : undefined;
  const blockText = readString(asRecord(errorBlock), "content");
  const text = readString(stored, "message") ?? blockText;
  if (!text && message.status !== "error") {
    return null;
  }
  const occurredAt = stored?.occurredAt;
  return {
    message: text ?? "(no error message was stored)",
    details: readString(stored, "details"),
    occurredAt: typeof occurredAt === "number" ? occurredAt : message.updatedAt,
  };
}

function extractPrompt(messages: Array<ChatMessageRecord>, failed: ChatMessageRecord): string | null {
  const index = messages.findIndex((message) => message.id === failed.id);
  const before = index === -1 ? messages : messages.slice(0, index);
  const user = [...before].reverse().find((message) => message.role === "user");
  if (!user) {
    return null;
  }
  const parsed = asRecord(parseJson(user.content));
  const text = readString(parsed, "text") ?? (parsed ? null : user.content);
  if (!text) {
    return null;
  }
  return text.length > MAX_PROMPT_CHARS ? `${text.slice(0, MAX_PROMPT_CHARS)}… [truncated]` : text;
}

export async function collectIssueReport(
  input: { sessionId?: string; messageId?: string },
  sessions: IssueReportSessionPort,
): Promise<IssueReport> {
  const message = input.messageId ? ((await sessions.getMessage?.(input.messageId)) ?? null) : null;
  const sessionId = input.sessionId ?? message?.sessionId;
  const session = sessionId ? await sessions.get(sessionId) : null;

  const error = message ? extractError(message) : null;
  let prompt: string | null = null;
  if (message && sessions.listMessages) {
    prompt = extractPrompt(await sessions.listMessages(message.sessionId), message);
  }

  const until = error?.occurredAt ?? null;
  const since = message ? message.createdAt - LOG_LEAD_MS : null;
  const windowed =
    until !== null && since !== null ? await getLogsInWindow({ since, until: until + LOG_TAIL_MS }) : getCapturedLogs();
  const logs = windowed.slice(-MAX_LOG_LINES).map((line) => ({ ...line, text: redactText(line.text) }));

  return {
    generatedAt: Date.now(),
    environment: {
      daemonVersion: resolveDaemonVersion(),
      installKind: detectInstallKind(),
      os: `${platform()} ${release()}`,
      arch: arch(),
      runtime: typeof Bun === "undefined" ? `node ${process.version}` : `bun ${Bun.version}`,
      uptimeSeconds: Math.round(process.uptime()),
      logFile: getDaemonLogFilePath() ? redactText(getDaemonLogFilePath() ?? "") : null,
    },
    session: session
      ? {
          agentId: session.agentId ?? null,
          providerId: session.providerId ?? null,
          modelId: session.modelId ?? null,
          status: session.status ?? null,
        }
      : null,
    error: error
      ? {
          message: redactText(error.message),
          details: error.details ? redactText(error.details) : null,
          occurredAt: error.occurredAt,
        }
      : null,
    prompt: prompt ? redactText(prompt) : null,
    logs,
  };
}
