import type { ArgosClient } from "../argos";

export type RouteClient = Pick<ArgosClient, "route">;

/** Starting an MCP server, testing a provider: the server may download or wait on a network first. */
export const SLOW_MS = 90_000;
/** Downloads (ACP agents, updates): the same limits as the desktop. */
export const INSTALL_MS = 5 * 60_000;
export const UPDATE_MS = 10 * 60_000;

export const errorText = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? error.message : fallback;

/** "1 tool", "3 tools". */
export const count = (amount: number, noun: string): string => `${amount} ${noun}${amount === 1 ? "" : "s"}`;

/** A command line as words; quotes keep spaces together. Backslashes stay, for Windows paths. */
export function splitCommand(text: string): Array<string> {
  return [...text.matchAll(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)].map((match) =>
    match[0].replaceAll(/"([^"]*)"|'([^']*)'/g, (_, double?: string, single?: string) => double ?? single ?? ""),
  );
}

/** `KEY=value` (or `Key: value`) lines; blank lines are skipped, other lines are an error. */
export function parsePairs(text: string, separator: "=" | ":"): Record<string, string> {
  return Object.fromEntries(
    text
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => {
        const at = line.indexOf(separator);
        if (at < 1) {
          // The line itself may be a secret, so it isn't repeated.
          throw new Error(`Every line needs a name, then "${separator}", then its value.`);
        }
        return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
      }),
  );
}
