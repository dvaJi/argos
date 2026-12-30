// What the server's agents used: tokens, their cost at API rates, and how much of a plan is left.
// The shapes mirror packages/shared-contracts/src/routes/usage.routes.ts.
import type { RouteClient } from "./shared";
import { SLOW_MS } from "./shared";

export type UsageWindow = "past24h" | "7d" | "30d" | "90d";
export type UsageMetric = "cost" | "tokens";

export type UsageDay = { date: string; costUsd: number | null; totalTokens: number };
export type UsageShare = {
  id: string;
  label: string;
  costUsd: number | null;
  totalTokens: number;
  messageCount: number;
};
export type UsageStats = {
  window: UsageWindow;
  summary: {
    rawTokenCostUsd: number | null;
    cachedInputTokens: number;
    outputTokens: number;
    activeDays: number;
    messageCount: number;
    costQuality: { unpricedTurns: number };
  };
  dailySeries: Array<UsageDay>;
  services: Array<UsageShare>;
  modelBreakdown: Array<UsageShare & { providerId: string }>;
};

export type LimitWindow = {
  id: string;
  label: string;
  usedPercent: number;
  windowMinutes: number | null;
  resetsAt: number | null;
};
export type LimitProvider = {
  id: string;
  label: string;
  plan: string | null;
  observedAt: number | null;
  windows: Array<LimitWindow>;
  error?: string;
};

/** The server reads the agents' own logs for this, which can take a while. */
export const getUsage = (client: RouteClient, window: UsageWindow): Promise<UsageStats> =>
  client.route<UsageStats>("usage.getStats", { window }, SLOW_MS);

/** `readAt` is the clock the countdowns are worked out from. */
export async function getLimits(client: RouteClient): Promise<{ providers: Array<LimitProvider>; readAt: number }> {
  const { providers } = await client.route<{ providers: Array<LimitProvider> }>("usage.getLimits", {}, SLOW_MS);
  return { providers, readAt: Date.now() };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "2d 4h", "3h 12m", "8m". */
export function formatDuration(ms: number): string {
  const left = Math.max(0, ms);
  const days = Math.floor(left / DAY);
  const hours = Math.floor((left % DAY) / HOUR);
  const minutes = Math.floor((left % HOUR) / MINUTE);
  return days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

/** "$1,234.50". Spending under a cent shows as such instead of as nothing. */
export function formatCost(usd: number | null): string {
  if (usd === null) {
    return "–";
  }
  if (usd > 0 && usd < 0.01) {
    return "<$0.01";
  }
  const [whole = "0", cents = "00"] = usd.toFixed(2).split(".");
  return `$${whole.replaceAll(/\B(?=(\d{3})+$)/g, ",")}.${cents}`;
}

/** "950", "12.3K", "4M". */
export function formatTokens(tokens: number): string {
  const units = ["", "K", "M", "B", "T"];
  let value = tokens;
  let unit = 0;
  // 999.95 already rounds to 1000, which belongs to the next unit.
  while (value >= 999.95 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${unit === 0 ? Math.round(value) : Number(value.toFixed(1))}${units[unit]}`;
}

export const formatUsage = (item: { costUsd: number | null; totalTokens: number }, metric: UsageMetric): string =>
  metric === "cost" ? formatCost(item.costUsd) : formatTokens(item.totalTokens);

export type LimitView = {
  id: string;
  label: string;
  /** Percent of the window still available. */
  left: number;
  tone: "ok" | "low" | "out";
  detail: string;
};

/** How a plan window reads: what's left, when it resets, and whether it is going faster than time is. */
export function describeLimit(window: LimitWindow, now: number): LimitView {
  const left = Math.max(0, Math.min(100, Math.round(100 - window.usedPercent)));
  const untilReset = window.resetsAt === null ? null : window.resetsAt - now;
  const reset = untilReset === null ? "Starts when you next use it" : `Resets in ${formatDuration(untilReset)}`;
  let pace = "";
  if (untilReset !== null && window.windowMinutes !== null && left > 0) {
    const elapsed = 1 - Math.max(0, Math.min(1, untilReset / (window.windowMinutes * MINUTE)));
    pace = window.usedPercent - elapsed * 100 > 5 ? " · using it faster than it refills" : "";
  }
  return {
    id: window.id,
    label: window.label,
    left,
    tone: left <= 10 ? "out" : left <= 25 ? "low" : "ok",
    detail: `${reset}${pace}`,
  };
}

export type UsageBar = { key: string; label: string; costUsd: number | null; totalTokens: number };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-05" as "Dec 5". The server's days are plain dates, so no time zone gets involved. */
export function formatDay(date: string): string {
  const [, month, day] = date.split("-").map(Number);
  return `${MONTHS[(month ?? 1) - 1]} ${day}`;
}

/** Longer windows show a bar per week, counted back from today: 90 bars are too thin to tap. */
const MAX_BARS = 31;

export function toBars(days: Array<UsageDay>): Array<UsageBar> {
  if (days.length <= MAX_BARS) {
    return days.map((day) => ({ ...day, key: day.date, label: formatDay(day.date) }));
  }
  const bars: Array<UsageBar> = [];
  for (let end = days.length; end > 0; end -= 7) {
    const week = days.slice(Math.max(0, end - 7), end);
    const first = week[0]!.date;
    const last = week.at(-1)!.date;
    const priced = week.filter((day) => day.costUsd !== null);
    bars.unshift({
      key: first,
      label: first === last ? formatDay(first) : `${formatDay(first)} – ${formatDay(last)}`,
      costUsd: priced.length > 0 ? priced.reduce((sum, day) => sum + (day.costUsd ?? 0), 0) : null,
      totalTokens: week.reduce((sum, day) => sum + day.totalTokens, 0),
    });
  }
  return bars;
}

export const amount = (item: { costUsd: number | null; totalTokens: number }, metric: UsageMetric): number =>
  metric === "cost" ? (item.costUsd ?? 0) : item.totalTokens;

/**
 * Every token, the agents' numbers added up. The server's own total leaves out Claude Code's
 * cached tokens, so it would come out lower than the list under it.
 */
export const totalTokens = (stats: Pick<UsageStats, "services">): number =>
  stats.services.reduce((sum, service) => sum + service.totalTokens, 0);

/** Biggest first, leaving out what used nothing. */
export const rank = <T extends UsageShare>(items: Array<T>, metric: UsageMetric): Array<T> =>
  items
    .filter((item) => item.totalTokens > 0 || (item.costUsd ?? 0) > 0)
    .sort((a, b) => amount(b, metric) - amount(a, metric));
