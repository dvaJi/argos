const MAX_FORMATTED_DATES = 64;
const formattedDates = new Map<string, string>();
let dayFormatter: Intl.DateTimeFormat | null | undefined;

function formatDay(date: Date): string {
  if (dayFormatter === undefined) {
    dayFormatter =
      typeof Intl !== "undefined" && typeof Intl.DateTimeFormat === "function" ? new Intl.DateTimeFormat() : null;
  }
  return dayFormatter ? dayFormatter.format(date) : date.toLocaleDateString();
}

function formatDate(timestamp: number): string {
  const date = new Date(timestamp);
  const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  let formatted = formattedDates.get(key);
  if (formatted === undefined) {
    formatted = formatDay(date);
    if (formattedDates.size >= MAX_FORMATTED_DATES) {
      formattedDates.clear();
    }
    formattedDates.set(key, formatted);
  }
  return formatted;
}

/** Compact age of a timestamp: now, 5m, 3h, 2d, then a locale date. */
export function relativeTime(timestamp: number, now = Date.now()): string {
  const minutes = Math.round((now - timestamp) / 60_000);
  if (minutes < 1) {
    return "now";
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  const days = Math.round(hours / 24);
  if (days < 7) {
    return `${days}d`;
  }
  return formatDate(timestamp);
}
