/**
 * State shared by the per-request instances of one in-memory MCP server.
 *
 * Over MCP-over-ACP a fresh server instance is built for every request (the
 * MCP SDK requires that), so anything that must outlive a request — a research
 * session started by one tool call and read by the next, rate-limit counters —
 * lives here instead of on the instance. The owner creates one per server
 * registration and disposes it when the registration goes away.
 */
export interface InMemoryServerSharedState {
  /** The value stored under `key`, created by `create` on first use. */
  get<T>(key: string, create: () => T): T;
  /** Runs `dispose` when the owner drops this state. */
  onDispose(dispose: () => void): void;
}
