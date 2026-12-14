export const TRIGGER_TYPES = ["webhook", "folder", "http", "command", "stream"] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

export type TriggerTrust = "owner" | "outside";

/** A filter evaluated against the event before a run starts. Dotted paths, Pine-style operators. */
export type TriggerWhen = Record<string, unknown>;

export interface TriggerTypeInfo {
  label: string;
  description: string;
  /** Only owner trust can start it (it runs code or holds credentials). */
  ownerOnly?: boolean;
}

export const TRIGGER_TYPE_INFO: Record<TriggerType, TriggerTypeInfo> = {
  webhook: {
    label: "Webhook",
    description: "POST to a URL. GitHub, CI, scripts, or any service that can send a request.",
  },
  folder: {
    label: "Folder watch",
    description: "Start when a new file lands in a folder.",
  },
  http: {
    label: "HTTP poll",
    description: "Watch a URL, JSON field, or page fragment and run when it changes.",
  },
  command: {
    label: "Command poll",
    description: "Run a command on an interval and start when its output changes.",
    ownerOnly: true,
  },
  stream: {
    label: "Event stream",
    description: "Hold an SSE or WebSocket connection: smee.io, ntfy, CI streams.",
  },
};

export interface TriggerConfig {
  /** Folder watch: absolute folder path. */
  path?: string;
  /** Folder watch: optional filename glob such as *.pdf. */
  pattern?: string;
  /** HTTP poll / event stream: URL. */
  url?: string;
  /** HTTP poll: GET or POST. */
  method?: "GET" | "POST";
  /** HTTP poll: POST body. */
  body?: string;
  /** Poll interval ("5m", "30s"). */
  every?: string;
  /** Regex applied to the response, command output, or stream message. */
  match?: string;
  /** JSON dot path into the response or stream message ("data.price", "items.0.state"). */
  jsonPath?: string;
  /** Authorization bearer token. Use ${ARGOS_TRIGGER_NAME} to read it from the daemon environment. */
  token?: string;
  /** Header to send the token in. Default: Authorization. */
  tokenHeader?: string;
  /** Extra headers. Values are not redacted; use ${ARGOS_TRIGGER_*} references for secrets. */
  headers?: Record<string, string>;
  /** Command poll: command line. */
  command?: string;
  /** Command poll: working directory. Default: the daemon's trigger data directory. */
  cwd?: string;
  /** Command poll: per-run timeout ("30s"). */
  timeout?: string;
  /** Command poll: keep the command running and report each line instead of polling. */
  follow?: boolean;
  /** Event stream: sse or websocket. Default: derived from the URL scheme. */
  kind?: "sse" | "websocket";
  /** Event stream (SSE): only messages with this event name. */
  event?: string;
}

export interface TriggerRecord {
  id: string;
  name: string;
  type: TriggerType;
  config: TriggerConfig;
  prompt: string;
  agentId: string;
  sessionId: string | null;
  /** Folder new sessions open. Null: the agent's default project. */
  projectDir: string | null;
  /** Start each new session in its own git worktree of projectDir, branched from this branch on origin. */
  worktreeBase: string | null;
  /** Most runs active at once; further events wait in a queue. Null: no limit. */
  maxConcurrent: number | null;
  trust: TriggerTrust;
  enabled: boolean;
  webhookPath: string | null;
  /** Absolute URL to call the webhook; null until the daemon's origin is known. */
  webhookUrl: string | null;
  secret: string | null;
  when: TriggerWhen;
  lastRunAt: number | null;
  lastEventAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface TriggerUpsertInput {
  id?: string;
  name: string;
  type: TriggerType;
  config: TriggerConfig;
  prompt: string;
  agentId: string;
  sessionId?: string | null;
  projectDir?: string | null;
  worktreeBase?: string | null;
  /** Omit to keep the stored limit; null removes it. */
  maxConcurrent?: number | null;
  trust?: TriggerTrust;
  enabled?: boolean;
  when?: TriggerWhen;
}

export const TRIGGER_RUN_STATUSES = [
  "queued",
  "starting",
  "running",
  /** The agent asked something and waits for an answer. */
  "waiting",
  "done",
  "failed",
  "cancelled",
] as const;
export type TriggerRunStatus = (typeof TRIGGER_RUN_STATUSES)[number];

export interface TriggerRun {
  id: string;
  triggerId: string;
  triggerName: string;
  triggerType: TriggerType;
  status: TriggerRunStatus;
  /** What happened, in one line. Comes from the event, so it can be outside text. */
  label: string;
  /** The chat the run works in; null until it starts. */
  sessionId: string | null;
  error: string | null;
  queuedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface TriggerRunCounts {
  running: number;
  waiting: number;
  queued: number;
  /** In the last 24 hours. */
  failed: number;
}

export interface TriggerRunFilter {
  triggerId?: string;
  /** Only failed runs among the finished ones. */
  failedOnly?: boolean;
}
