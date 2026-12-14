import type { TriggerConfig, TriggerTrust, TriggerType } from "@argos/shared/triggers";

export interface TriggerEvent {
  /** Short event name stored with the run: received, changed, line, message, added. */
  type: string;
  payload: unknown;
  /** A retry of the same logical event is dropped while the key is recent. */
  dedupeKey?: string;
}

interface TriggerStatusPatch {
  lastError?: string | null;
  lastEventAt?: number;
}

/** Small persistent bag per trigger: poll baselines, cursors, recent dedupe keys. */
export interface TriggerStateStore {
  get<T = unknown>(key: string): T | undefined;
  set(key: string, value: unknown): void;
}

export interface TriggerSourceContext {
  triggerId: string;
  triggerName: string;
  type: TriggerType;
  trust: TriggerTrust;
  config: TriggerConfig;
  secret: string | null;
  dataDir: string;
  signal: AbortSignal;
  /** False when the trigger's queue is full and the event was dropped. */
  emit(event: TriggerEvent): boolean;
  setStatus(patch: TriggerStatusPatch): void;
  log(level: "debug" | "info" | "warn" | "error", message: string): void;
  state: TriggerStateStore;
}

export interface TriggerSource {
  start(): Promise<void>;
  stop(): Promise<void>;
  handleRequest?(request: Request): Promise<Response>;
}

export interface TriggerTypeDefinition {
  type: TriggerType;
  /** It runs code or holds credentials, so outside trust is refused. */
  ownerOnly?: boolean;
  /** The runtime generates and hands out a bearer/HMAC secret. */
  usesSecret?: boolean;
  validate(config: TriggerConfig): TriggerConfig;
  create(config: TriggerConfig, context: TriggerSourceContext): TriggerSource;
}
