import { describe, expect, test } from "bun:test";
import { describeLimit, formatCost, formatDuration, formatTokens, rank, toBars, totalTokens } from "./usage";
import type { LimitWindow } from "./usage";

const HOUR = 3_600_000;
const session: LimitWindow = { id: "s", label: "Session", usedPercent: 38, windowMinutes: 300, resetsAt: 2 * HOUR };

describe("usage numbers", () => {
  test("cost", () => {
    expect([null, 0, 0.004, 0.5, 1234.5, 1_234_567.891].map(formatCost)).toEqual([
      "–",
      "$0.00",
      "<$0.01",
      "$0.50",
      "$1,234.50",
      "$1,234,567.89",
    ]);
  });

  test("tokens move to the next unit instead of reading 1000K", () => {
    expect([0, 999, 1000, 12_345, 999_960, 4_000_000, 2_500_000_000].map(formatTokens)).toEqual([
      "0",
      "999",
      "1K",
      "12.3K",
      "1M",
      "4M",
      "2.5B",
    ]);
  });

  test("durations", () => {
    expect([-5, 8 * 60_000, 3.2 * HOUR, 52 * HOUR].map(formatDuration)).toEqual(["0m", "8m", "3h 12m", "2d 4h"]);
  });
});

describe("plan limits", () => {
  test("says what's left and when it resets", () => {
    // 3 of 5 hours gone, 38% used: no hurry.
    expect(describeLimit(session, 0)).toEqual({
      id: "s",
      label: "Session",
      left: 62,
      tone: "ok",
      detail: "Resets in 2h 0m",
    });
  });

  test("warns when it's used faster than time passes, and when little is left", () => {
    const fast = describeLimit({ ...session, usedPercent: 80 }, 0);
    expect(fast.tone).toBe("low");
    expect(fast.detail).toContain("faster");
    const empty = describeLimit({ ...session, usedPercent: 100 }, 0);
    expect(empty).toMatchObject({ left: 0, tone: "out", detail: "Resets in 2h 0m" });
  });

  test("a window that hasn't started has no countdown", () => {
    expect(describeLimit({ ...session, usedPercent: 0, resetsAt: null }, 0).detail).toBe("Starts when you next use it");
  });
});

describe("usage chart", () => {
  const days = (length: number) =>
    Array.from({ length }, (_, index) => ({
      date: new Date(Date.UTC(2026, 9, 1 + index)).toISOString().slice(0, 10),
      costUsd: index === 0 ? null : 1,
      totalTokens: 10,
    }));

  test("a month has a bar per day", () => {
    const bars = toBars(days(30));
    expect(bars).toHaveLength(30);
    expect(bars[0]).toMatchObject({ label: "Oct 1", costUsd: null });
  });

  test("90 days become weeks ending today, losing nothing", () => {
    const bars = toBars(days(90));
    expect(bars).toHaveLength(13);
    expect(bars.at(-1)!.label).toBe("Dec 23 – Dec 29");
    expect(bars.reduce((sum, bar) => sum + bar.totalTokens, 0)).toBe(900);
    expect(bars.reduce((sum, bar) => sum + (bar.costUsd ?? 0), 0)).toBe(89);
  });

  test("ranks by the shown number and drops unused entries", () => {
    const share = (id: string, costUsd: number | null, totalTokens: number) => ({
      id,
      label: id,
      costUsd,
      totalTokens,
      messageCount: 1,
    });
    const items = [share("cheap", 1, 900), share("dear", 5, 100), share("none", null, 0)];
    expect(rank(items, "cost").map(({ id }) => id)).toEqual(["dear", "cheap"]);
    expect(rank(items, "tokens").map(({ id }) => id)).toEqual(["cheap", "dear"]);
    expect(totalTokens({ services: items })).toBe(1000);
  });
});
