import { describe, expect, test } from "bun:test";
import { ago, describeConnection, duration, INITIAL_CONNECTION, serverReachable } from "./connection";
import type { ConnectionInfo } from "./connection";

const NOW = 1_000_000;
const info = (patch: Partial<ConnectionInfo>): ConnectionInfo => ({ ...INITIAL_CONNECTION, ...patch });

describe("connection summary", () => {
  test("online is connected", () => {
    expect(describeConnection(info({ status: "online" }), NOW)).toMatchObject({ tone: "ok", label: "Connected" });
  });

  test("socket down but requests working reads as paused live updates, not offline", () => {
    const summary = describeConnection(
      info({ status: "offline", lastRequestOkAt: NOW - 3000, nextRetryAt: NOW + 4200, attempt: 3 }),
      NOW,
    );
    expect(summary.tone).toBe("degraded");
    expect(summary.label).toBe("Live updates paused");
    expect(summary.detail).toContain("Retrying in 5s (attempt 3).");
  });

  test("nothing getting through is down, with the reason", () => {
    const summary = describeConnection(
      info({
        status: "offline",
        lastRequestOkAt: NOW - 60_000,
        lastRequestFailedAt: NOW - 1000,
        lastRequestError: "The server took too long to answer.",
        nextRetryAt: NOW + 1000,
        attempt: 1,
      }),
      NOW,
    );
    expect(summary).toMatchObject({ tone: "down", label: "Can't reach server" });
    expect(summary.detail).toBe("The server took too long to answer. Retrying in 1s.");
  });

  test("a retry that is due reads as reconnecting", () => {
    const summary = describeConnection(info({ status: "offline", nextRetryAt: NOW - 10, attempt: 2 }), NOW);
    expect(summary.detail).toContain("Reconnecting… (attempt 2)");
  });

  test("signed out and connecting", () => {
    expect(describeConnection(info({ status: "revoked" }), NOW).label).toBe("Signed out");
    expect(describeConnection(info({ status: "connecting" }), NOW).label).toBe("Connecting…");
    expect(describeConnection(info({ status: "connecting", lastRequestOkAt: NOW }), NOW).label).toBe(
      "Reconnecting live updates…",
    );
  });

  test("reachability follows the latest request", () => {
    expect(serverReachable(info({}))).toBe(false);
    expect(serverReachable(info({ lastRequestOkAt: 5 }))).toBe(true);
    expect(serverReachable(info({ lastRequestOkAt: 5, lastRequestFailedAt: 6 }))).toBe(false);
    expect(serverReachable(info({ lastRequestOkAt: 7, lastRequestFailedAt: 6 }))).toBe(true);
  });
});

test("time formatting", () => {
  expect(ago(NOW - 2000, NOW)).toBe("just now");
  expect(ago(NOW - 42_000, NOW)).toBe("42s ago");
  expect(ago(NOW - 5 * 60_000, NOW)).toBe("5m ago");
  expect(ago(NOW - 3 * 3_600_000, NOW)).toBe("3h ago");
  expect(duration(45_000)).toBe("45s");
  expect(duration(3 * 3_600_000 + 5 * 60_000)).toBe("3h 5m");
  expect(duration(2 * 86_400_000 + 4 * 3_600_000)).toBe("2d 4h");
});
