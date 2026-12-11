import type { ProviderExecutionPort } from "@argos/backend-core";
import type { TurnCoordinator } from "./turnCoordinator";
import { SessionBusyError } from "./sessionBusy";

/** What a provider's turn driver supports; replaces `providerId === "acp"` checks. */
export interface ProviderDriverCapabilities {
  /** Manual context compaction (`compactSession`). */
  compact: boolean;
}

export interface ProviderDriver<Port> {
  port: Port;
  capabilities: ProviderDriverCapabilities;
}

/**
 * Resolves the turn driver for a session from its `providerId`. Providers
 * without a dedicated driver (every LLM provider id) use the fallback.
 */
export function createProviderDriverRegistry<Port, Key extends string>(options: {
  getSession(sessionId: string): Promise<unknown>;
  drivers: Record<Key, ProviderDriver<Port>>;
  fallback: Key;
}) {
  const driverForProvider = (providerId: string | null | undefined): ProviderDriver<Port> => {
    if (providerId && Object.hasOwn(options.drivers, providerId)) {
      return options.drivers[providerId as Key];
    }
    return options.drivers[options.fallback];
  };
  return {
    driverForProvider,
    async driverFor(sessionId: string): Promise<ProviderDriver<Port>> {
      const session = (await options.getSession(sessionId)) as { providerId?: string | null } | null | undefined;
      return driverForProvider(session?.providerId);
    },
  };
}

type TurnPort = Required<
  Pick<ProviderExecutionPort, "sendMessage" | "steerActiveTurn" | "respondToolInteraction" | "cancelGeneration">
>;

/**
 * The turn-affecting half of the composite provider port. Each call resolves
 * the session's driver and runs under the session's lock, so e.g. a STOP that
 * arrives while a send is still starting runs after it and cancels that turn.
 */
export function createTurnRouter(options: {
  driverFor(sessionId: string): Promise<ProviderDriver<TurnPort>>;
  coordinator: Pick<TurnCoordinator, "withSessionLock" | "isBusy">;
}) {
  const { driverFor, coordinator } = options;
  const locked = <T>(sessionId: string, fn: (port: TurnPort) => Promise<T>) =>
    coordinator.withSessionLock(sessionId, async () => fn((await driverFor(sessionId)).port));
  return {
    sendMessage: (sessionId: string, content: Parameters<TurnPort["sendMessage"]>[1]) =>
      locked(sessionId, (port) => port.sendMessage(sessionId, content)),
    /**
     * Busy check, `prepare` (e.g. a retry rewriting the transcript) and the send,
     * all under one session lock: no other send can start between the check and
     * the rewrite, or write rows the rewrite would delete.
     */
    sendPrepared: (sessionId: string, prepare: () => Promise<Parameters<TurnPort["sendMessage"]>[1]>) =>
      locked(sessionId, async (port) => {
        if (coordinator.isBusy(sessionId)) {
          throw new SessionBusyError(sessionId);
        }
        return port.sendMessage(sessionId, await prepare());
      }),
    steerActiveTurn: (sessionId: string, content: Parameters<TurnPort["steerActiveTurn"]>[1]) =>
      locked(sessionId, (port) => port.steerActiveTurn(sessionId, content)),
    respondToolInteraction: (...args: Parameters<TurnPort["respondToolInteraction"]>) =>
      locked(args[0], (port) => port.respondToolInteraction(...args)),
    cancelGeneration: (sessionId: string) => locked(sessionId, (port) => port.cancelGeneration(sessionId)),
    /**
     * True from the moment a turn is reserved, including while it is still
     * starting (worker spawn, undo snapshot), unlike `getActiveGeneration`.
     */
    isTurnBusy: (sessionId: string) => coordinator.isBusy(sessionId),
  };
}
