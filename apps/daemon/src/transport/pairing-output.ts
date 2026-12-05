import { formatRemoteMachinePairingCode } from "@argos/shared/remoteMachinePairing";

export type PairingInstructionsInput = {
  token: string;
  shortCode: string;
  expiresAt: number;
  /** Origins other devices can reach (see resolveReachableOrigins). */
  reachableOrigins: Array<string>;
  /** Used when no reachable origin exists (loopback bind): same-machine browser access. */
  fallbackOrigin: string;
};

/** Human-readable pairing instructions for the terminal. */
export function formatPairingInstructions(input: PairingInstructionsInput): string {
  const minutes = Math.max(1, Math.round((input.expiresAt - Date.now()) / 60_000));
  const lines = [
    "",
    `  Pair a device (single use, expires in ${minutes} min)`,
    "",
    `    Pairing code:  ${input.shortCode}`,
  ];

  if (input.reachableOrigins.length === 0) {
    lines.push(
      `    Address:       ${input.fallbackOrigin}  (loopback only: start with --host 0.0.0.0 to pair other devices)`,
    );
    lines.push(`    Browser link:  ${input.fallbackOrigin}/pair?token=${input.token}`);
  } else {
    input.reachableOrigins.forEach((origin, index) => {
      lines.push(`    ${index === 0 ? "Address:      " : "              "} ${origin}`);
    });
    const primary = input.reachableOrigins[0];
    const desktopCode = formatRemoteMachinePairingCode(`${primary}/pair?token=${input.token}`);
    lines.push("");
    lines.push("    Phone: open Argos, enter an address above and the pairing code.");
    if (desktopCode) lines.push(`    Desktop (Machines → Connect): ${desktopCode}`);
  }

  lines.push("", "  Run `argos-daemon pair` any time to pair another device.", "");
  return lines.join("\n");
}
