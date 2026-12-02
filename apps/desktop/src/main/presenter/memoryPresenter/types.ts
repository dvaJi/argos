export type MemoryWriteOutcome =
  | { action: "created"; id: string }
  | { action: "updated"; id: string }
  | { action: "superseded"; id: string; supersededId: string; created?: boolean }
  | { action: "noop"; reason: string; id?: string }
  | { action: "challenged"; targetId: string; challengerId: string };
