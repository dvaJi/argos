import { describe, expect, test } from "bun:test";
import { ArgosError } from "./errors";
import {
  COMMAND_MAX_ATTEMPTS,
  COMMAND_RETRY_DELAYS_MS,
  newCommandId,
  routeCommand,
  shouldRetryCommand,
} from "./commands";

const timeout = new ArgosError("request_timeout", "slow");

describe("shouldRetryCommand", () => {
  test("retries lost requests only when the server has receipts", () => {
    expect(shouldRetryCommand(timeout, 1, true)).toBe(true);
    expect(shouldRetryCommand(new ArgosError("endpoint_unreachable", "x"), 1, true)).toBe(true);
    expect(shouldRetryCommand(timeout, 1, false)).toBe(false);
  });

  test("never retries an answer from the server or past the attempt limit", () => {
    expect(shouldRetryCommand(new ArgosError("route_failed", "busy"), 1, true)).toBe(false);
    expect(shouldRetryCommand(new Error("boom"), 1, true)).toBe(false);
    expect(shouldRetryCommand(timeout, COMMAND_MAX_ATTEMPTS, true)).toBe(false);
  });
});

describe("routeCommand", () => {
  const client = (features: Array<string>, failures: number) => {
    const calls: Array<Record<string, unknown>> = [];
    return {
      calls,
      getInfo: () => ({ features }),
      route: async <T>(_name: string, input: unknown): Promise<T> => {
        calls.push(input as Record<string, unknown>);
        if (calls.length <= failures) {
          throw timeout;
        }
        return { accepted: true } as T;
      },
    };
  };
  const noSleep = async () => undefined;

  test("retries with the same command id", async () => {
    const c = client(["commandReceipts"], 2);
    await expect(routeCommand(c, "chat.sendMessage", { sessionId: "s1" }, noSleep)).resolves.toEqual({
      accepted: true,
    });
    expect(c.calls).toHaveLength(3);
    expect(new Set(c.calls.map((call) => call.commandId)).size).toBe(1);
    expect(c.calls[0]).toEqual(expect.objectContaining({ sessionId: "s1" }));
  });

  test("waits through a network blip of about half a minute, then gives up", async () => {
    const c = client(["commandReceipts"], Number.POSITIVE_INFINITY);
    const waits: Array<number> = [];
    await expect(
      routeCommand(c, "chat.sendMessage", {}, async (ms) => {
        waits.push(ms);
      }),
    ).rejects.toBe(timeout);
    expect(waits).toEqual(COMMAND_RETRY_DELAYS_MS);
    expect(c.calls).toHaveLength(COMMAND_MAX_ATTEMPTS);
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThanOrEqual(30_000);
  });

  test("does not retry against a server without receipts", async () => {
    const c = client([], 1);
    await expect(routeCommand(c, "chat.sendMessage", {}, noSleep)).rejects.toBe(timeout);
    expect(c.calls).toHaveLength(1);
  });

  test("command ids are unique and long enough for the server", () => {
    const ids = new Set(Array.from({ length: 100 }, newCommandId));
    expect(ids.size).toBe(100);
    for (const id of ids) {
      expect(id.length).toBeGreaterThanOrEqual(8);
    }
  });
});
