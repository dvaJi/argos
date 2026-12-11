// Idempotent sends. A send whose response is lost (timeout, network drop) may still have
// reached the server; retrying it blindly would start a second turn. With command receipts
// the client tags the send with an id and retries with the same id, and the server answers
// the retry with the first result. Older servers ignore the id, so the app retries only when
// the server advertises `commandReceipts` in its welcome message.
import { ArgosError } from "./errors";

/** Errors where the request may or may not have reached the server. */
const TRANSPORT_ERRORS = new Set(["request_timeout", "endpoint_unreachable"]);

/**
 * Waits between attempts. An unreachable server fails fast, so the waits (not the request
 * timeout) must cover a real network blip: wifi to cellular, a tailnet reconnecting.
 */
export const COMMAND_RETRY_DELAYS_MS = [2000, 5000, 10_000, 20_000];
export const COMMAND_MAX_ATTEMPTS = COMMAND_RETRY_DELAYS_MS.length + 1;

export function newCommandId(): string {
  const random = () => Math.random().toString(36).slice(2, 10).padEnd(8, "0");
  return `cmd-${Date.now().toString(36)}-${random()}${random()}`;
}

/** Whether a failed command should be retried with the same id. */
export function shouldRetryCommand(error: unknown, attempt: number, serverHasReceipts: boolean): boolean {
  return (
    serverHasReceipts &&
    attempt < COMMAND_MAX_ATTEMPTS &&
    error instanceof ArgosError &&
    TRANSPORT_ERRORS.has(error.code)
  );
}

type CommandClient = {
  route<T>(name: string, input: unknown): Promise<T>;
  getInfo(): { features: Array<string> };
};

/**
 * Read on every attempt, not once: a reconnect during the retries may reach a server
 * with different capabilities (an update, another daemon behind the same address).
 */
function serverHasReceipts(client: CommandClient): boolean {
  return new Set(client.getInfo().features).has("commandReceipts");
}

/** Runs a turn-affecting route with a command id, retrying lost requests when that is safe. */
export async function routeCommand<T>(
  client: CommandClient,
  name: string,
  input: Record<string, unknown>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<T> {
  const commandId = newCommandId();
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await client.route<T>(name, { ...input, commandId });
    } catch (error) {
      if (!shouldRetryCommand(error, attempt, serverHasReceipts(client))) {
        throw error;
      }
      await sleep(COMMAND_RETRY_DELAYS_MS[attempt - 1]);
    }
  }
}
